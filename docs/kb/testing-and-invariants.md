---
title: Testing Strategy, Invariants, Shared Fixtures & Debug Tooling
scope: Full 63-file Vitest map (61 fast + 2 soak), CI gates, shared test fixtures, leak gates, Profiler & debug overlays
tags: [testing, vitest, invariants, soak, jolt, fixtures, profiler, debug-draw, ci]
source_files:
  - package.json
  - vite.config.ts
  - .github/workflows/deploy.yml
  - src/test/joltSetup.ts
  - src/test/simTestFixtures.ts
  - src/render/three/__tests__/mockWebGL2Renderer.ts
  - src/render/three/__tests__/snowVfxParityHelper.ts
  - src/ui/__tests__/loadHudStyles.ts
  - src/core/architecture.test.ts
  - src/sim/__tests__/soak50km.test.ts
  - src/render/three/__tests__/clipmapStreaming.soak.test.ts
  - src/sim/__tests__/joltPhysics.test.ts
  - src/render/three/__tests__/graphicsTracker.test.ts
  - src/sim/debugDrawBuffer.ts
  - src/render/three/debugOverlay.ts
  - src/captureHarness.ts
  - scripts/captureFrames.ts
  - scripts/captureScenarios.ts
  - scripts/calibrateClocks.ts
  - scripts/calibrateClocks.test.ts
last_verified: 2026-12-31
---

# Testing Strategy, Invariants, Shared Fixtures & Debug Tooling

## 1. Running Verification & CI Gates

Vitest runs headlessly in Node (`vite.config.ts`: `environment: 'node'`, `include: ['src/**/*.test.ts', 'scripts/**/*.test.ts']`, `setupFiles: ['./src/test/joltSetup.ts']`). `joltSetup.ts` boots Jolt WASM once per worker and registers the default `JoltRuntime`.

```bash
npm run typecheck   # Strict tsc on src/ AND scripts/*.ts (0 errors; enforces noUnusedLocals/noUnusedParameters)
npm run test:fast   # 94/94 test files, 751/751 tests (excludes soak suites, 15 s timeout)
npm run test:soak   # 3/3 test files, 5/5 tests (--no-file-parallelism: memoryStability.soak + clipmapStreaming.soak + soak50km)
npm run test:run    # Full suite (97 test files, 756 tests)
npm run build       # Production Vite bundle -> dist/
npm run capture     # Headless Chromium WebGL2 screenshot CLI using playwright-core (scripts/captureFrames.ts)
```

`.github/workflows/deploy.yml` runs `typecheck`, `test:fast`, `test:soak`, and `build` in CI on pushes to `main` before deploying `./dist` to GitHub Pages.

### Shared Test Helpers
- **`src/test/joltSetup.ts`:** Worker-once Jolt WASM init + default `JoltRuntime`.
- **`src/test/simTestFixtures.ts`:** Reusable stub `TrailSegment`, `TrailWindow`, `TerrainFieldView`, `EntityPoolViews`, and `createStubSimState` builders shared across `sim/` and `render/` tests.
- **`src/render/three/__tests__/mockWebGL2Renderer.ts`:** Minimal mock WebGL2 context verifying `gl.texSubImage3D`, `UNPACK_*` hygiene, and `initTexture` ordering in Node.
- **`src/render/three/__tests__/snowVfxParityHelper.ts`:** Shared Option C GPU snow VFX parity & shader verification helpers used by `snowVfx.test.ts` and `ws5bRegressions.test.ts`.
- **`src/ui/__tests__/loadHudStyles.ts`:** Reads and concatenates `src/ui/styles/*.css` for Node/Vitest CSS assertions.

---

## 2. Full Test Suite Map (63 Files: 61 Fast + 2 Soak)

### Core & Architectural Contracts (11 files)
- `src/core/architecture.test.ts` (11 `it(...)` tests: 10 AST/graph checks covering layer isolation, DOM headlessness, zero `getInstance()`, zero `sg-*` in `core/`, `render/` & `ui/` & `audio/` restricted to `sim/contracts.ts`, zero circular imports across prod `src/`, zero hardcoded canonical content IDs in layout/pacing/QA/render dispatch modules, plus 1 indirect DOM-access self-test)
- `src/core/eventBus.test.ts`, `fixedLoop.test.ts`, `input.test.ts`, `math.test.ts`, `noise.test.ts`, `profiler.test.ts`, `rng.test.ts`, `screenWakeLock.test.ts`, `spatialGrid.test.ts`, `tiltInput.test.ts`

### Content Validation (2 files)
- `src/content/content.test.ts` (stages, campaign levels, skiers, 5 present tiers, hazards, ramps, creatures, delivery zones, scenery rules, `SUNSET_CLOCK_TUNING`, `computeSunsetClockDrainRate`, gameplay tuning overrides)
- `src/content/__tests__/contentTraits.test.ts` (declarative trait coverage across hazards/ramps/creatures/delivery zones/presents, capped present promotion/demotion parity, and custom novel-ID trait dispatch)

### Headless Simulation (13 files: 12 fast + 1 soak)
- `src/sim/qaControls.test.ts` (`forkMode`, `reset()`, auto-timer freeze, clock scrubbing)
- `src/sim/__tests__/campaignFlow.test.ts` (12-level Alpine Journey flow, push-off, Goal Stage stop/gates, timeout dusk/dawn retry, finale transition to Endless Slopes)
- `src/sim/__tests__/simControllers.test.ts` (`DaylightClockController` + `LevelTransitionController` unit tests)
- `src/sim/__tests__/lookaheadTree.test.ts` (`TrailLookaheadTree` pooled slot reuse, Tier-1/Tier-2 lists)
- `src/sim/__tests__/terrainFieldSubsystems.test.ts` (`TerrainClearanceCache`, `TerrainMacroCache`, `TerrainStripEvaluator` & `terrainFieldMath` unit tests)
- `src/sim/__tests__/mountainField.test.ts` (20 tests: downhill cone, Tier-1/Tier-2 promotion, 2D V-wedge/radial continuity, `ghostSpines`, rebase invariance, G1/G2/G3, `LayoutEngine` parity, `sampleColumnGrid`)
- `src/sim/__tests__/trailSpline.test.ts` (up-locked frames, curvature clamps, fork seams, `IslandDivider`, `safeX`, `MountainSurfaceSampler`)
- `src/sim/__tests__/joltPhysics.test.ts` (**`0 B` Jolt WASM memory leak**, `> 52°` cliff rejection, heightfield parity, carving, ramps, wipeout tumble)
- `src/sim/__tests__/physicsAndWorld.test.ts` (carving, restoring torque, perks incl. Nutcracker `iceGrip` & Clockwork `daylightClock`, Golden Glow, ramp launches, pickups/deliveries/wipeouts, bears, rebasing, `CameraRig`, chasm fall; legacy `scoreAttack` test removed)
- `src/sim/__tests__/sunsetAndAirlift.test.ts` (accelerating sunset clock, delivery bonuses, Helicopter Airlift phases, progressive 0–14 km ramp)
- `src/sim/__tests__/creatureSystem.test.ts` (85 m sleep gate, telegraph/attack/recover cycle, `<= 1` `sampleSurface`/tick reuse)
- `src/sim/__tests__/ws3Regressions.test.ts` (WS-3 sim/physics/terrain regression gates, `TerrainMacroCache.shiftOrigin`, and `JoltContactSolver` bubble slot pruning)
- `src/sim/__tests__/layoutClearanceAndRng.test.ts` (Phase 3 `SegmentClearanceLedger` window isolation & per-track salted RNG independence)
- `src/sim/__tests__/trailSpineParity.test.ts` (Phase 4 bit-exact IEEE-754 64-bit FNV-1a parity digests across all 7 `src/sim/spine/` modules)
- `src/sim/__tests__/runModePolicyAndWindowParity.test.ts` (Phase 5 `RunModePolicy` unit tests & bit-exact `TrailWindow` / `trailSegmentPlanner` / `trailLookaheadBuilder` parity digests)
- **`src/sim/__tests__/soak50km.test.ts` *(soak, `< 20 s` timeout)*** — 50+ km run across 100+ forks, 200+ rebases, all 5 stages, O(1) pool bounds, physics sanity guards, and `sim.dispose()`.

### Rendering & Graphics (27 files: 26 fast + 1 soak)
- Core renderer/GPU/terrain/VFX: `graphicsTracker.test.ts` (0 GPU leaks + static ban on raw `new THREE.Mesh/...`), `terrainAndRenderer.test.ts` (CDLOD 1-draw-call `InstancedMesh`, zero border cracks/T-junctions, `ClipmapDataStore` uploads/invalidation/context restore, `SceneryCellStreamer`, shader expansion), `cameraAndAtlas.test.ts`, `smoothNormals.test.ts`, `skyDome.test.ts`, `characterAnimation.test.ts`, `skierAnimation.test.ts`, `skierPhysicsAndRagdoll.test.ts`, `rescueHelicopter.test.ts`, `goldenGlowVfx.test.ts`, `stumbleBurstVfx.test.ts`, `snowVfx.test.ts`, `whiteoutAndAngels.test.ts`, `ws4Regressions.test.ts`, `ws5bRegressions.test.ts`
- Procedural model suites: `chapterGateModel.test.ts`, `folkAFrameModel.test.ts`, `folkCabinModel.test.ts`, `folkHelicopterModel.test.ts`, `lanternPostModel.test.ts`, `presentModels.test.ts`, `rockModels.test.ts`, `skierModels.test.ts`, `skiRampModel.test.ts`, `slalomGateModel.test.ts`, `trailGateModel.test.ts`
- **`src/render/three/__tests__/clipmapStreaming.soak.test.ts` *(soak)*** — Long-distance toroidal clipmap streaming & upload soak test.

### UI & HUD (6 files)
- `src/ui/__tests__/uiFormatting.test.ts` (pure formatters, skier cards incl. preserved Nutcracker/Clockwork Man, transition visuals/copy, UI isolation check)
- `src/ui/__tests__/gameUi.test.ts` (zero per-frame DOM node creation, parchment HUD bar, popups, airlift banner, campaign/endless modals, `resetRunState()`, `dispose()`)
- `src/ui/__tests__/bottomMessageMotion.test.ts` (push-off prompt & arrival/transition bottom-message motion curves)
- `src/ui/__tests__/campaignProgress.test.ts` (campaign chapter unlock & persistence helpers)
- `src/ui/__tests__/steeringPref.test.ts` (standard vs. tilt steering preference persistence & resolution)
- `src/ui/devPanel.test.ts` (`DevPanel` QA drawer, `?dev=` / storage persistence, level/stage/goal controls, auto-timer & time scale)

### Build & Asset Scripts (6 files)
- `scripts/assetDownsamplePlugin.test.ts` (Vite `sharp` WebP/PNG downsample & disk-cache plugin)
- `scripts/calibrateClocks.test.ts` (campaign daylight clock trajectory/solver/audit unit tests + fast real-Jolt L1/L3 smoke gate)
- `scripts/captureFrames.test.ts` (`playwright-core` visual capture CLI & argument parsing)
- `scripts/captureScenarios.test.ts` (declarative visual capture scenario catalog)
- `scripts/httpsCert.test.ts` (dev/preview HTTPS certificate helper)
- `scripts/importSpriteStrip.test.ts` (offline sprite strip importer CLI)

---

## 3. Profiling, Runtime Debug Overlays & Visual Capture

- **3D Debug Draw (`G` key):** Enables `DebugDrawBuffer` (`src/sim/debugDrawBuffer.ts`) rendered by `DebugOverlay3D` (`src/render/three/debugOverlay.ts`): `safeX` green line, collider wireframes (amber stumble, red lethal, magenta creature), yellow delivery rings, orange fork V-wedges, cyan chunk lines, skier normal/downhill/velocity vectors.
- **Telemetry & Leak HUD (`P` key):** Displays `Profiler` timings (`frameMs`, `simMs`, `renderMs`, `streamMs`, `fps`), `ThreeRenderer.getStats()` (`drawCalls`, `triangles`, `activeChunks`/`queuedChunks`, `geometries`, `textures`, tracked objects/resources), `rebaseCount`, and `GraphicsTracker.checkLeaks(20, true, scene)` (runs every `20 s` in dev builds or while telemetry is visible).
- **Deterministic Visual Capture (`npm run capture`):** `scripts/captureFrames.ts` drives headless Chromium via `playwright-core` (replacing the earlier hand-rolled CDP client) against the `?capture=1` harness (`src/captureHarness.ts`, typed by `src/captureContract.ts`) and declarative scenario catalog (`scripts/captureScenarios.ts`) to produce PNG frames and contact sheets under `.captures/`.
- **Era & Bot Evaluation Reports:**
  - `npm run era:report -- --campaign --seeds 20` — statistical terrain/pacing/reachability report across Endless base stages and campaign levels (pinch widths, wall angles, Tier-1 repeat rates, `SafeEnv`, `UnreachP`, blind-crest timings).
  - `npm run playtest:bots -- --mode campaign --levels 1,3,4,6,7,9,10,12 --seeds 2` — headless Jolt-backed bot playtest checking skill separation (`novice`/`average`/`expert`/`greedy`), risk-safe score delta, camera warnings, and Jolt WASM memory delta.
  - `npm run calibrate:clocks -- --mode audit --levels all --seeds 8 --strict` — campaign daylight budget auditor and solver (`--mode suggest` compares candidate `PresentDef.timeBonusSec` tuples; `--mode audit` gates Opener → Mid → Capstone envelopes and counterfactual separation using headless Jolt episodes).
