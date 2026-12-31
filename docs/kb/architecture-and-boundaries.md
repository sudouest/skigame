---
title: Architecture, Layer Boundaries & Core Plumbing
scope: Module layering, dependency rules, composition root, fixed loop, EventBus, floating origin, core plumbing, build/CI
tags: [architecture, boundaries, core, main, fixed-loop, event-bus, rebase, deploy, ci]
source_files:
  - src/main.ts
  - src/captureContract.ts
  - src/captureHarness.ts
  - src/core/architecture.test.ts
  - src/core/fixedLoop.ts
  - src/core/eventBus.ts
  - src/core/input.ts
  - src/core/tiltInput.ts
  - src/core/screenWakeLock.ts
  - src/core/spatialGrid.ts
  - src/core/profiler.ts
  - src/core/noise.ts
  - src/core/rng.ts
  - src/core/math.ts
  - src/sim/contracts.ts
  - src/sim/physics/joltRuntime.ts
  - src/test/joltSetup.ts
  - src/test/simTestFixtures.ts
  - scripts/assetDownsamplePlugin.ts
  - scripts/captureFrames.ts
  - scripts/httpsCert.ts
  - vite.config.ts
  - tsconfig.json
  - package.json
  - .github/workflows/deploy.yml
last_verified: 2026-12-31
---

# Architecture, Layer Boundaries & Core Plumbing

## 1. Module Layering & Dependency Rules

The repository (142 production files: 81,178 TS LOC + 3,312 CSS LOC, plus 41,840 test/helper LOC across 63 test suites) enforces a strict acyclic layered architecture with explicit dependency injection and **zero singletons**.

```text
                    ┌──────────────────┐
                    │   src/main.ts    │  Composition Root (mountSkiGame)
                    └────────┬─────────┘
         ┌───────────┬───────┴────────┬───────────┐
         ▼           ▼                ▼           ▼
    ┌─────────┐ ┌─────────┐    ┌────────────┐ ┌────────┐
    │ src/ui/ │ │ src/sim/│    │src/render/ │ │src/core│
    │ (HTML)  │ │(Headless│    │  three/    │ │(Plumb.)│
    └────┬────┘ └────┬────┘    │ (SOLE 3D)  │ └────────┘
         │           │         └─────┬──────┘      ▲
         │     (contracts only)      │             │
         ├───────────┴───────────────┼─────────────┤
         ▼                           ▼             │
    ┌──────────────┐            ┌─────────┐        │
    │ src/content/ │───────────▶│  none   │        │
    │ (Pure Data)  │            └─────────┘        │
    └──────────────┘                               │
         └─────────────────────────────────────────┘
              (sim, render, ui all use core & content)
```

### Automated Boundary Enforcement

Three test suites parse TypeScript AST / module graphs to guarantee boundaries never erode (`src/core/architecture.test.ts` contains 11 `it(...)` tests: 10 AST/graph checks + 1 indirect DOM-access matcher self-test):

| Test Gate | File | Rule Enforced |
| :--- | :--- | :--- |
| Core isolation | `src/core/architecture.test.ts` | `src/core/` cannot import `three` or `sim`, `render`, `ui`, `content`, `tools`. |
| Content purity | `src/core/architecture.test.ts` | `src/content/` cannot import `three`, `sim`, `render`, `ui`, `tools`, or reference DOM globals. |
| Sim headlessness | `src/core/architecture.test.ts` | `src/sim/` cannot import `three`, `render`, `ui`, `tools`, or reference DOM globals (`window`, `document`, `HTMLElement`, `requestAnimationFrame`, `cancelAnimationFrame` — including via `globalThis`/`self`). |
| Zero singletons | `src/core/architecture.test.ts` | No file anywhere in `src/` may declare a `getInstance` method/function/property/variable. |
| Core CSS isolation | `src/core/architecture.test.ts` | `src/core/` production files cannot hardcode `sg-*` UI CSS classes (UI opt-out uses `INPUT_IGNORE_ATTR = 'data-input-ignore'`). |
| Render isolation | `src/core/architecture.test.ts` | `src/render/` production files may import only `src/sim/contracts.ts` from `sim/` and cannot import `ui`, `audio`, or `tools`. |
| UI isolation | `src/core/architecture.test.ts` & `src/ui/__tests__/uiFormatting.test.ts` | `src/ui/` production files cannot import `three`, `render/`, `audio/`, `tools/`, or any `sim/` file other than `src/sim/contracts.ts`. |
| Audio isolation | `src/core/architecture.test.ts` | `src/audio/` production files may import only `src/sim/contracts.ts` from `sim/` and cannot import `three`, `render/`, `ui/`, or `tools/`. |
| Zero import cycles | `src/core/architecture.test.ts` | No circular imports across production files in `src/`. |
| Trait-driven dispatch guard | `src/core/architecture.test.ts` | Forbids hardcoded canonical content ID literals (`pine_tree`, `boulder_*`, `ski_ramp_*`, `gift_*`, `village_plaza`, `child_solo`, `sled_duo`, `bear_patrol`) inside `src/sim/layout/*.ts`, `segmentPacing.ts`, `skiSimulationQa.ts`, `instancePools.ts`, `contactShadows.ts`, `rockModels.ts`, and `skiRampModel.ts`. |
| DOM-access matcher guard | `src/core/architecture.test.ts` | Self-test confirming `globalThis.window`, `self.document`, and bracket access are caught while safe property names pass. |
| GPU factory mandate | `src/render/three/__tests__/graphicsTracker.test.ts` | No production file in `src/render/three/` (except `graphicsUtils.ts`) may call `new THREE.Mesh/InstancedMesh/Line/LineSegments/LineLoop/Points(...)`. |

> **Important:** `src/sim/contracts.ts` is the sole interface seam shared across `sim`, `render/three`, `ui`, and `audio`. Internally, `src/sim/` keeps large subsystems strictly acyclic via `src/sim/layout/` (10 track modules + `SegmentClearanceLedger`), `src/sim/spine/` (7 geometry modules), and `RunModePolicy` (`runModePolicy.ts`) + `trailSegmentPlanner.ts` + `trailLookaheadBuilder.ts`.

---

## 2. Composition Root (`src/main.ts`) & Frame Pipeline

`bootPhysicsRuntime()` asynchronously loads Jolt WASM using a Vite `?url` asset import (`jolt-physics/jolt-physics.wasm.wasm?url`, passed to `initJolt({ locateFile: () => joltWasmUrl })` so paths resolve safely under both `base: '/skigame/'` and Capacitor `WKWebView`) and constructs a DI `JoltRuntime`. If startup fails, `src/main.ts` renders a clean boot fallback UI instead of leaving a blank viewport.

`mountSkiGame(viewportEl, hudRootEl, physicsRuntime?)` imports `ThreeRenderer` from the trimmed `src/render/three/index.ts` barrel and wires all instances explicitly:
- Starts paused on the storybook cover (`overlayMode = 'cover'`) in **Alpine Journey** campaign mode (`gameMode: 'campaign'`, `campaignLevel: 1`, `startStageId: DEFAULT_ENTRY_STAGE_ID` `'powder-bowl'`, `progressiveDifficulty: false`).
- Treats **`SkiSimulation` as the single source of truth** (zero duplicated shadow vars for mode/level/timer/debug/fork state).
- Routes all run transitions (`startRun`, `startEndlessRun`, `retryCampaignLevel`, `pauseRun`, `resumeRun`, `restartRun`, `returnToMenu`, QA level/stage/goal jumps) through unified `setPlaybackState` and `transitionRun` lifecycle helpers.
- Wires `InputManager` (with `TiltInputController` and `PUSH_OFF_TUNING.maxLaunchAngleRad`), `ScreenWakeLock`, `GameUI`, optional collapsible `DevPanel` (`?dev=1|0` or persisted `localStorage` preference, toggled via 5-tap menu unlock), and the dev-only / `?capture=1` deterministic capture harness via `installCaptureHarness` (`src/captureHarness.ts`, typed by `src/captureContract.ts`).
- Disposes `sim`, `renderer`, `ui`, `input`, `wakeLock`, capture harness, and `physicsRuntime` cleanly on `pagehide`.

### 4-Phase Frame Loop (`src/core/fixedLoop.ts`, `src/main.ts`)

1. **`onBeforeFrame(clampedDt)`**: samples `input.sampleFrameInto(inputFrame)`, processes toggles (`B`/`G`/`P`/`Esc`) even while paused, and accumulates single-frame edges (`pushOff`, `pointerSteerDelta`) across 0-step 120/144 Hz frames.
2. **Fixed physics steps** (`while (!paused && accum >= 1/60 && steps < stepCap)`): `src/main.ts` passes `maxSubSteps: 5`; calls `sim.savePreviousPoses()` then `sim.step(1/60, intent)`; clears consumed intent on `worldGeneration` change or clears `pointerSteerDelta` after the first substep.
3. **`onRender(alpha, frameDtSec)`**: runs `renderer.sync(simState, alpha, frameDtSec)` (budgeted `ClipmapDataStore` + `TerrainClipmap` + `SceneryCellStreamer` + `LandmarkStreamer`), runs GPU leak check every `20.0 s` in dev/telemetry mode, refreshes telemetry every `0.2 s`, and calls `ui.update(...)` (plus `devPanel.update(...)` when active).
4. Window `blur` and `document.visibilitychange` (`hidden`) reset held inputs and pause active play.

Key `FixedLoop` constants: `FIXED_DT = 1 / 60`, `MAX_FRAME_TIME = 0.25`, class default `maxSubSteps = Math.ceil(maxFrameTime / fixedDt) + 2` (`17`; overridden to `5` in `src/main.ts`), plus `sustainedSlowMaxSubSteps` (default `4`) which engages catch-up backoff once `consecutiveHighSubstepFrames >= 2`.

---

## 3. Typed `EventBus<SimEventMap>` (`src/core/eventBus.ts`, `src/sim/contracts.ts`)

`EventBus` is zero-allocation per `emit()` and re-entrancy safe (`emitDepth` defers compaction to `sweepInactive()`). **All payloads emitted by simulation modules are reused scratch objects — listeners MUST NOT retain references across ticks.**

| Event Name | Emitter | Payload Highlights |
| :--- | :--- | :--- |
| `PRESENT_PICKED_UP` | `CollisionSystem` | `presentDefId`, `worldX/Y/Z`, `lockedPoints`, `timeBonusSec`, `isGlowing`, `carriedCount`, `maxCapacity` |
| `PRESENT_DELIVERED` | `CollisionSystem` | `deliveryZoneId`, `countDelivered`, `pointsAwarded`, `totalScore`, `timeBonusSec`, `worldX/Y/Z` |
| `GOLDEN_GLOW_ACTIVATED` | `CollisionSystem` | `source: 'slalom_gate'`, `durationSec`, `worldX/Y/Z` |
| `PLAYER_WIPEOUT` | `CollisionSystem` | `hazardId`, `effect` (`'wipeout' \| 'stumble'`), `presentsDropped`, `worldX/Y/Z`, `recoverySec` |
| `PLAYER_RECOVERED` | `AirliftController` | `worldX/Y/Z`, `invulnerableSec` |
| `FORK_ENTERED` | `SkiSimulation` | `chosenSide` (`'left' \| 'center' \| 'right'`), `newSegmentId`, `newStageId`, `previousStageId` |
| `WORLD_REBASED` | `SkiSimulation` | `rebaseCount`, `deltaX/Y/Z`, `totalOffsetX/Y/Z` (single canonical definition in `contracts.ts`) |
| `CREATURE_TELEGRAPH` | `CreatureSystem` | `creatureDefId`, `soundId`, `worldX/Y/Z`, `distanceToPlayerM`, `showEdgeIndicator`, `edgeSide` |
| `LEVEL_STARTED` | `SkiSimulation` | `levelNumber`, `levelName`, `attemptNumber`, `reason` |
| `GOAL_REACHED` | `SkiSimulation` | `levelNumber`, `levelName`, `isCampaignFinale`, `levelScore`, `totalScore`, `levelDelivered`, `timeRemainingSec` |
| `GOAL_GATE_ENTERED` | `LevelTransitionController` | `choice` (`'next' \| 'replay' \| 'restart'`), `fromLevel`, `toLevel`, `enteredEndless` |
| `LEVEL_TIMED_OUT` | `LevelTransitionController` | `levelNumber`, `attemptNumber`, `revertedScore` |

---

## 4. Translation-Only 128 m Floating-Origin Rebasing

Triggered at the end of `SkiSimulation.step()` whenever `Math.abs(curr.posX|Y|Z) >= WORLD_REBASE_THRESHOLD_M (128)`.

`performOriginRebase(dx, dy, dz)` subtracts `(dx, dy, dz)` from:
1. `currSkier` and `prevSkier` (`posX/Y/Z`, `groundY`).
2. `trailWindow.rebaseOrigin(dx, dy, dz)` (active segments, `TrailLookaheadTree` Tier-1/Tier-2/Goal spines, and `ghostSpines`).
3. `airliftController.shiftOrigin(dx, dy, dz)`.
4. `pools.shiftOrigin(dx, dy, dz)` (all entity pools).
5. `collisionSystem.shiftOrigin(dx, dz)` (`hazardGrid` + `presentGrid` only — `deliveryGrid` was removed because delivery zones are scanned directly).
6. `cameraRig.shiftOrigin(dx, dy, dz)`.
7. `surfaceSample.{groundY, macroY, nearestSpineY}`, `contactSolver.shiftOrigin(dx, dy, dz)`, `physics.shiftOrigin(dx, dy, dz)`, and `physics.invalidateSurfaceCache()`.
8. Accumulates `state.rebase.offsetX/Y/Z`, translates `mountainField.shiftOrigin(dx, dy, dz)` (delegating to `TerrainMacroCache.shiftOrigin(...)` to preserve valid cached macro nodes in place, synchronized with `TerrainStripEvaluator`), and emits `WORLD_REBASED`.
9. `ThreeRenderer` performs zero texel re-evaluations or GPU uploads on `ClipmapDataStore` across fractional rebases and shifts `SceneryCellStreamer`, `LandmarkStreamer`, `SnowVfx`, `CarveSprayVfx`, `StumbleBurstVfx`, `GoldenGlowShockwaveVfx`, and `dirLight` transforms.

---

## 5. Core Plumbing Summary (`src/core/`)

| Module | Key Exports | Notes / Contracts |
| :--- | :--- | :--- |
| `math.ts` | `clamp`, `lerp`, `inverseLerp`, `smoothstep`, `smootherstep`, `damp`, `wrapAngle`, `angleDelta`, `lerpAngle`, `clampAngleAround`, `degToRad`, `radToDeg` | `damp()` is framerate-independent exponential smoothing. `wrapAngle` wraps to `[-PI, PI)`. |
| `rng.ts` | `SeededRng`, `hashString`, `hashCoords2DU32`, `hashCoords2D`, `normalizeSeedUint` | Zero-alloc Mulberry32 PRNG; `.fork(salt)` derives an independent stream. |
| `noise.ts` | `gradientNoise2D`, `fbm2D`, `ridgedNoise2D`, `smoothRidgedNoise2D` | 16 unit 2D gradients, quintic `C^2` fade, 32-bit lattice hash (safe past 50 km). |
| `spatialGrid.ts` | `SpatialGrid<T>` | Integer-packed cell keys, query-stamp dedup, pooled buckets, O(1) `shiftOrigin()`. |
| `profiler.ts` | `Profiler`, `ProfilerSnapshot` | EMA timings (`frameMs`, `simMs`, `renderMs`, `streamMs`, peaks, `fps`) + named counters. |
| `input.ts` | `InputManager`, `INPUT_IGNORE_ATTR`, `createInputFrameState`, `isInteractiveUiTarget`, `isEditableKeyboardTarget` | Keyboard/pointer/touch manager using `data-input-ignore="true"` instead of `sg-*` class names. |
| `tiltInput.ts` | `TiltInputController`, `TiltControlStatus` | Accelerometer/DeviceOrientation tilt steering with HTTPS & permission state machine. |
| `screenWakeLock.ts` | `ScreenWakeLock` | Injectable Wake Lock API wrapper keeping mobile screens awake during active runs. |

---

## 6. Build, Config & Deployment

- **TypeScript (`tsconfig.json`):** `target: "ES2022"`, `module: "ESNext"`, `moduleResolution: "bundler"`, `strict: true`, `noUncheckedIndexedAccess: true`, **`noUnusedLocals: true`**, **`noUnusedParameters: true`**, `noEmit: true`.
- **`npm run typecheck` (`package.json`):** Runs `tsc --noEmit` on `src/` **and** a matching strict check (including `noUnusedLocals` / `noUnusedParameters`) on `scripts/*.ts`.
- **Vite & Vitest (`vite.config.ts`):**
  - `base: '/skigame/'`, `plugins: [assetDownsamplePlugin()]`, and `optimizeDeps: { exclude: ['jolt-physics'] }`.
  - `scripts/assetDownsamplePlugin.ts` (powered by `sharp` `^0.35.6`, disk-cached in `node_modules/.cache/skigame-assets`) handles query-param image transforms at dev/build time (`?w=&h=&cols=&rows=&dilate=&pad=&q=&format=webp|png`), emitting lossless WebP sprites for `src/render/three/assets/*.png` and lossy `q=82` WebP UI artwork for `src/ui/assets/*.jpg`.
  - CLI tooling: `scripts/importSpriteStrip.ts` (using `sharp`) and `scripts/captureFrames.ts` (using `playwright-core`, replacing the earlier hand-rolled CDP client, for headless Chromium WebGL2 screenshot capture via `npm run capture`) share strict CLI argument parsing (`parseStrictCliArgs` built on `node:util` `parseArgs`).
  - HTTPS dev/preview server configured via `scripts/httpsCert.ts` (for mobile tilt sensor testing; disable via `DISABLE_HTTPS=1`).
  - `test.environment: 'node'`, `test.include: ['src/**/*.test.ts', 'scripts/**/*.test.ts']`, `test.setupFiles: ['./src/test/joltSetup.ts']`.
- **CI / Deploy (`.github/workflows/deploy.yml`):** Push to `main` runs Node 22: `npm ci` → **`npm run typecheck`** → **`npm run test:fast`** → **`npm run test:soak`** → **`npm run build`** → deploys `./dist` to GitHub Pages.

---

## 7. Implemented Code vs. `DESIGN.md` Aspirational Delta

| Feature in `DESIGN.md` | Current Status in Repo |
| :--- | :--- |
| Procedural 3D models & 2.5D animated sprites | **Implemented** via `src/render/three/models/` (15 modules) and 11 PNG sheets in `src/render/three/assets/` (imported via `scripts/importSpriteStrip.ts` and transcoded to lossless WebP at build/dev time via `scripts/assetDownsamplePlugin.ts`). |
| `stage-designer.html`, `asset-inspector.html`, `src/tools/` | **Not implemented** (only `index.html` and `src/main.ts` exist). |
| `public/assets/`, `.glb` mesh loading, `THREE.AnimationMixer` | **Not implemented** (`LandmarkStreamer` retains an `assetWaiter` hook). |
| Audio manager / SFX / music | **Not implemented** (`soundId` exists on `CreatureDef` / `CREATURE_TELEGRAPH` only). |
| Ogre (`ogreThrower`), Yeti (`yetiFlankAmbush`), `yetiRepellent` | **Removed** unwired union members from `src/content/types.ts`; only `bear_patrol` is implemented. |
| `scoreAttack` mode & `livesRemaining` | **Removed** dead legacy mode/field from `contracts.ts`, `collisionSystem.ts`, `skiSimulation.ts`, and `simTestFixtures.ts`. |
| Capacitor iOS/Android wrappers, haptics, Game Center | **Not implemented** (safe-area CSS, PWA support, wake lock, tilt sensors, and `webglcontextlost` recovery are in place). |
