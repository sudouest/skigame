---
title: Testing Strategy, Invariants, Shared Fixtures & Debug Tooling
scope: Full 51-file Vitest map (49 fast + 2 soak), CI gates, shared test fixtures, leak gates, Profiler & debug overlays
tags: [testing, vitest, invariants, soak, jolt, fixtures, profiler, debug-draw, ci]
source_files:
  - package.json
  - vite.config.ts
  - .github/workflows/deploy.yml
  - src/test/joltSetup.ts
  - src/test/simTestFixtures.ts
  - src/render/three/__tests__/mockWebGL2Renderer.ts
  - src/core/architecture.test.ts
  - src/sim/__tests__/soak50km.test.ts
  - src/render/three/__tests__/clipmapStreaming.soak.test.ts
  - src/sim/__tests__/joltPhysics.test.ts
  - src/render/three/__tests__/graphicsTracker.test.ts
  - src/sim/debugDrawBuffer.ts
  - src/render/three/debugOverlay.ts
last_verified: 2026-12-20
---

# Testing Strategy, Invariants, Shared Fixtures & Debug Tooling

## 1. Running Verification & CI Gates

Vitest runs headlessly in Node (`vite.config.ts`: `environment: 'node'`, `include: ['src/**/*.test.ts', 'scripts/**/*.test.ts']`, `setupFiles: ['./src/test/joltSetup.ts']`). `joltSetup.ts` boots Jolt WASM once per worker and registers the default `JoltRuntime`.

```bash
npm run typecheck   # Strict tsc on src/ AND scripts/*.ts (0 errors; enforces noUnusedLocals/noUnusedParameters)
npm run test:fast   # 49/49 test files, 296/296 tests (~20.8 s; excludes soak suites)
npm run test:soak   # 2/2 test files, 3/3 tests (--no-file-parallelism: soak50km.test.ts + clipmapStreaming.soak.test.ts)
npm run test:run    # Full suite (51 test files, 299 tests)
npm run build       # Production Vite bundle -> dist/
```

`.github/workflows/deploy.yml` runs `typecheck`, `test:fast`, `test:soak`, and `build` in CI on pushes to `main` before deploying `./dist` to GitHub Pages.

### Shared Test Helpers
- **`src/test/joltSetup.ts`:** Worker-once Jolt WASM init + default `JoltRuntime`.
- **`src/test/simTestFixtures.ts`:** Reusable stub `TrailSegment`, `TrailWindow`, `TerrainFieldView`, `EntityPoolViews`, and `createStubSimState` builders shared across `sim/` and `render/` tests.
- **`src/render/three/__tests__/mockWebGL2Renderer.ts`:** Minimal mock WebGL2 context verifying `gl.texSubImage3D`, `UNPACK_*` hygiene, and `initTexture` ordering in Node.

---

## 2. Full Test Suite Map (51 Files: 49 Fast + 2 Soak)

### Core & Architectural Contracts (12 files)
- `src/core/architecture.test.ts` (8 AST/graph checks: layer isolation, DOM headlessness, zero `getInstance()`, zero `sg-*` in `core/`, `render/` & `ui/` restricted to `sim/contracts.ts`, zero circular imports across prod `src/`, indirect DOM-access self-test)
- `src/core/eventBus.test.ts`, `fixedLoop.test.ts`, `input.test.ts`, `math.test.ts`, `noise.test.ts`, `pool.test.ts`, `profiler.test.ts`, `rng.test.ts`, `screenWakeLock.test.ts`, `spatialGrid.test.ts`, `tiltInput.test.ts`

### Content Validation (1 file)
- `src/content/content.test.ts` (stages, campaign levels, skiers, 5 present tiers, hazards, ramps, creatures, delivery zones, scenery rules, `SUNSET_CLOCK_TUNING`, `computeSunsetClockDrainRate`, gameplay tuning overrides)

### Headless Simulation (12 files: 11 fast + 1 soak)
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
- **`src/sim/__tests__/soak50km.test.ts` *(soak, `< 20 s` timeout)*** — 50+ km run across 100+ forks, 200+ rebases, all 5 stages, O(1) pool bounds, physics sanity guards, and `sim.dispose()`.

### Rendering & Graphics (21 files: 20 fast + 1 soak)
- Core renderer/GPU/terrain: `graphicsTracker.test.ts` (0 GPU leaks + static ban on raw `new THREE.Mesh/...`), `terrainAndRenderer.test.ts` (CDLOD 1-draw-call `InstancedMesh`, zero border cracks/T-junctions, `ClipmapDataStore` uploads/invalidation/context restore, `SceneryCellStreamer`, shader expansion), `cameraAndAtlas.test.ts`, `smoothNormals.test.ts`, `skyDome.test.ts`, `characterAnimation.test.ts`, `skierPhysicsAndRagdoll.test.ts`, `rescueHelicopter.test.ts`, `goldenGlowVfx.test.ts`, `stumbleBurstVfx.test.ts`
- Procedural model suites: `folkAFrameModel.test.ts`, `folkCabinModel.test.ts`, `folkHelicopterModel.test.ts`, `lanternPostModel.test.ts`, `presentModels.test.ts`, `rockModels.test.ts`, `skierModels.test.ts`, `skiRampModel.test.ts`, `slalomGateModel.test.ts`, `trailGateModel.test.ts`
- **`src/render/three/__tests__/clipmapStreaming.soak.test.ts` *(soak)*** — Long-distance toroidal clipmap streaming & upload soak test.

### UI & HUD (3 files)
- `src/ui/__tests__/uiFormatting.test.ts` (pure formatters, skier cards incl. preserved Nutcracker/Clockwork Man, transition visuals/copy, UI isolation check)
- `src/ui/__tests__/gameUi.test.ts` (zero per-frame DOM node creation, parchment HUD bar, popups, airlift banner, campaign/endless modals, `resetRunState()`, `dispose()`)
- `src/ui/devPanel.test.ts` (`DevPanel` QA drawer, `?dev=` / storage persistence, level/stage/goal controls, auto-timer & time scale)

### Build & Asset Scripts (2 files)
- `scripts/httpsCert.test.ts` (dev/preview HTTPS certificate helper)
- `scripts/importSpriteStrip.test.ts` (offline sprite strip importer CLI)

---

## 3. Profiling & Runtime Debug Overlays

- **3D Debug Draw (`G` key):** Enables `DebugDrawBuffer` (`src/sim/debugDrawBuffer.ts`) rendered by `DebugOverlay3D` (`src/render/three/debugOverlay.ts`): `safeX` green line, collider wireframes (amber stumble, red lethal, magenta creature), yellow delivery rings, orange fork V-wedges, cyan chunk lines, skier normal/downhill/velocity vectors.
- **Telemetry & Leak HUD (`P` key):** Displays `Profiler` timings (`frameMs`, `simMs`, `renderMs`, `streamMs`, `fps`), `ThreeRenderer.getStats()` (`drawCalls`, `triangles`, `activeChunks`/`queuedChunks`, `geometries`, `textures`, tracked objects/resources), `rebaseCount`, and `GraphicsTracker.checkLeaks(20, true, scene)` (runs every `20 s` in dev builds or while telemetry is visible).
