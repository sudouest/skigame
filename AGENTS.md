# AGENTS.md — `skigame` Agent Guide

`skigame` is a 3rd-person cel-shaded cartoon downhill skiing game built with **TypeScript**, **Three.js (`^0.181.0`)**, **Vite (`^7.2.0`)**, **Vitest (`^4.0.0`)**, and **Jolt Physics WASM (`^1.1.2`)**.

- **Modes:** 12-level campaign (**Alpine Journey**, `gameMode: 'campaign'`) and **Endless Slopes** (`gameMode: 'endless'`) with a 240 s day–night cycle.
- **Boot screen:** Starts paused on the storybook cover (`overlayMode = 'cover'` in [src/main.ts](src/main.ts)).
- **Architecture:** Strict acyclic layers wired by dependency injection in `src/main.ts` (`mountSkiGame`):
  - `src/core/` — zero-alloc math, RNG, noise, `EventBus`, `FixedLoop`, `InputManager`, `SpatialGrid`, `Profiler`.
  - `src/content/` — pure data definitions (stages, campaign levels, characters, presents, hazards, tuning).
  - `src/sim/` — strictly headless 60 Hz simulation (`SkiSimulation`, `SkiPhysics` + quarantined Jolt WASM, `MountainField`, `TrailWindow` + `TrailLookaheadTree`, `CameraRig`, `CreatureSystem`, `LayoutEngine`).
  - `src/render/three/` — sole layer allowed to import `three`; 1-draw-call `0.5 m` instanced CDLOD clipmap (`ClipmapDataStore` + `TerrainClipmap`), decoupled `32 m` `SceneryCellStreamer`, procedural 3D models (`models/`, 15 modules), 2.5D sprite sheets (`assets/`, 11 PNG sheets transcoded to WebP at build/dev time), VFX, and `GraphicsTracker`/`GraphicsUtils`.
  - `src/ui/` — native Vite CSS (`styles/*.css`), 8 decomposed HUD/modal views (`views/`), storybook overlays, and optional `DevPanel` (`?dev=1|0`).
- **Seam:** `src/sim/contracts.ts` is the only module `src/render/` and `src/ui/` may import from `src/sim/`.

## Knowledge Base Router

Start with [docs/kb/INDEX.md](docs/kb/INDEX.md) for the full map, then jump directly to the relevant doc:

| KB Document | Read when... |
| :--- | :--- |
| [docs/kb/INDEX.md](docs/kb/INDEX.md) | Onboarding, checking top invariants, or cross-checking `DESIGN.md` vs. implemented reality |
| [docs/kb/architecture-and-boundaries.md](docs/kb/architecture-and-boundaries.md) | Adding modules/imports, touching `src/main.ts`, wiring `EventBus` events, rebasing, or CI/build config |
| [docs/kb/physics-and-simulation.md](docs/kb/physics-and-simulation.md) | Tuning skiing/carving/jumps/ramps, Jolt contact solving, collisions, airlift, clock, camera, bears, or PCG layout |
| [docs/kb/terrain-and-worldgen.md](docs/kb/terrain-and-worldgen.md) | Fixing cliffs/seams/discontinuities, modifying splines/forks/biomes/noise, or optimizing `MountainField` queries |
| [docs/kb/trail-generation-and-branching.md](docs/kb/trail-generation-and-branching.md) | Working on stage definitions, campaign finite-depth trees, Goal Stage, fork selection, or sliding window lifecycle |
| [docs/kb/piste-elements-and-parameters.md](docs/kb/piste-elements-and-parameters.md) | Designing/tuning a piste, auditing all elements/features/scenery that populate a run, or checking parametric stage knobs |
| [docs/kb/rendering-and-graphics.md](docs/kb/rendering-and-graphics.md) | Tuning CDLOD clipmap/shaders, materials, procedural models, sprites, VFX, draw calls, or GPU leak tracking |
| [docs/kb/gameplay-content-and-ui.md](docs/kb/gameplay-content-and-ui.md) | Editing stages, campaign levels, skiers, presents, hazards, controls/tilt/wake-lock, HUD overlays, or `DevPanel` |
| [docs/kb/testing-and-invariants.md](docs/kb/testing-and-invariants.md) | Writing tests, diagnosing CI/soak failures, checking shared fixtures, or using `G` / `P` debug overlays |

## Hard Invariants & Footguns

- **Layer & graph gates (`src/core/architecture.test.ts`):** 8 AST/graph checks enforce:
  - `src/core/`, `src/content/`, and `src/sim/` never import `three` or higher layers.
  - `src/content/` and `src/sim/` never reference DOM globals (including via `globalThis` / `self`).
  - Zero `getInstance()` singletons anywhere in `src/`.
  - Zero `sg-*` CSS class literals in `src/core/` (UI exclusion uses `data-input-ignore="true"`).
  - `src/render/` and `src/ui/` production files import **only** `src/sim/contracts.ts` from `src/sim/`.
  - Zero circular imports across production `src/`.
- **Mandatory `GraphicsUtils` & 0 GPU leaks (`src/render/three/__tests__/graphicsTracker.test.ts`):** Never write raw `new THREE.Mesh`, `InstancedMesh`, `Line`, `LineSegments`, `LineLoop`, or `Points` in `src/render/three/` outside `graphicsUtils.ts`. Create/dispose via `GraphicsUtils`, mark shared assets with `markAsCache`, and keep `checkLeaks(20, true, scene)` at 0 leaks.
- **128 m floating-origin rebasing:** When `|posX|`, `|posY|`, or `|posZ| >= 128`, `WORLD_REBASED` translates all world coordinates by `(dx, dy, dz)`. Keep noise in absolute coords (`uNoiseOriginModXZ/Y`, `NOISE_ORIGIN_MOD_PERIOD = 1024`), subtract `(dx, dy, dz)` in VFX/streamers/sim pools, and perform **zero** `ClipmapDataStore` texel re-evaluations or GPU uploads across fractional rebases.
- **Zero hot-loop heap allocations:** Allocate zero objects, arrays, closures, or DOM nodes inside `SkiSimulation.step()` (60 Hz), `ThreeRenderer.sync()` (60–144 Hz), and `GameUI.update()`. Reuse module-private scratch objects and dirty-checked DOM updates.
- **Packed `InstancedMesh` with `frustumCulled = false`:** Always pack active instances contiguously in `[0, count)` and keep `frustumCulled = false` on streaming pools, `TerrainClipmap`, `SkyDome`, and VFX pools (Three.js culls against base geometry bounds, not instance matrices).
- **Color, toon shading & fog floor:** Use `SRGBColorSpace` + `NoToneMapping` (never `ACESFilmicToneMapping`), a single cached `3×1` `NearestFilter` `NoColorSpace` toon `gradientMap`, explicit `linearToSRGBChannel` on `SRGB8_ALPHA8` albedo textures, and keep `FogExp2` distance clamped `>= 65 m`.
- **Clipmap & shadow rules:** Keep `tex.needsUpdate = true` before `renderer.initTexture(tex)` and keep incremental `DataArrayTexture` uploads on raw WebGL2 `gl.texSubImage3D`. Keep `castShadow = false` on billboards, outline hulls, glow meshes, and terrain.
- **Strict TypeScript on `src/` AND `scripts/*.ts`:** `npm run typecheck` enforces `strict`, `noUncheckedIndexedAccess`, `noUnusedLocals`, and `noUnusedParameters` across **both** `src/` and `scripts/*.ts`.
- **Node-safe headless renderer:** `ThreeRenderer` must construct and run with `headless: true` in Node/Vitest; guard browser-only APIs (`document`, `Image`, canvas loading) with `typeof document !== 'undefined'`.
- **Trail spline & height parity:** Maintain `|k(s)| * (halfWidth + skirtWidth) <= 0.395`, `|yawRad| <= 60°` (`<= 48°` at fork seams), and flat fork seams (`k = 0, bank = 0`). Query `MountainField` / `TerrainFieldView` directly (never `evaluateSurfaceAtX()` for terrain/prop parity).
- **Single-source camera clearance bounds:** Author shared gate arch, scenery canopy, cabin, and hazard sightline bounds in `src/content/cameraClearance.ts` (never duplicate gate/canopy dimensions inside `src/sim/` or hardcode hazard IDs in `CameraRig`). Use `HazardDef.cameraBounds` for tall hazards whose visuals exceed their collider, and `SegmentLandmarkRequirement.overheadClearanceY` for non-gate overhead landmarks (bridges/tunnels/arches). Guarded by `src/render/three/__tests__/cameraClearanceParity.test.ts` and `src/sim/__tests__/soak50km.test.ts`.
- **Trimmed render barrel:** External consumers (i.e. `src/main.ts`) import `ThreeRenderer` from `src/render/three/index.ts`; internal render modules import peers directly to avoid cycles.
- **Prefer trusted dependencies over hand-rolled tooling:** Do not hand-roll image codecs, protocol clients, CLI parsers, or build infrastructure just to avoid adding a package. Favor well-maintained libraries (e.g. `sharp`, `playwright-core`) or Node built-ins (`node:util` `parseArgs`), checking with the user when adding a non-obvious dependency. Keep runtime hot-loop game code (`src/core/noise.ts`, `src/core/rng.ts`, `sim`/`render` 60 Hz hot paths) lean and zero-alloc.

## Verification Commands

Run from the repo root (CI runs `typecheck`, `test:fast`, `test:soak`, and `build`):

```bash
npm run typecheck       # Strict tsc on src/ AND scripts/*.ts (noUnusedLocals/noUnusedParameters)
npm run test:fast       # Fast Vitest suite in Node (excludes soak suites, 15 s timeout)
npm run test:soak       # Serial soak suites (soak50km.test.ts + clipmapStreaming.soak.test.ts)
npm run test:run        # Full Vitest suite (fast + soak)
npm run build           # Production Vite bundle -> dist/
npm run import:sprite   # Offline sprite-strip CLI (scripts/importSpriteStrip.ts)
```

Dev/preview servers use HTTPS via `scripts/httpsCert.ts`; pass `DISABLE_HTTPS=1` for plain HTTP (e.g. headless automation).

For fast targeted iteration, run individual suites with `npx vitest run <path>`, reusing the shared helpers:
- `src/test/joltSetup.ts` — worker-once Jolt WASM initialization (auto-loaded by `vite.config.ts`).
- `src/test/simTestFixtures.ts` — stub `TrailSegment`, `TrailWindow`, `TerrainFieldView`, `EntityPoolViews`, and `createStubSimState`.
- `src/render/three/__tests__/mockWebGL2Renderer.ts` — minimal mock WebGL2 context for verifying `gl.texSubImage3D` and `initTexture` ordering in Node.

### Runtime Debug Shortcuts & Query Flags

- `G` — toggle 3D `DebugOverlay3D` (`safeX` line, collider wireframes, delivery rings, fork V-wedges, chunk lines, velocity/normal vectors).
- `P` — toggle telemetry & GPU leak HUD (`Profiler` timings, draw calls, clipmap chunk counts, `rebaseCount`, `GraphicsTracker.checkLeaks`).
- `B` — toggle blizzard weather; `Esc` — pause/resume.
- `?dev=1|0` — enable/disable the collapsible `DevPanel` QA drawer (persisted in `localStorage`).
- `?capture=1` — expose the dev-only `window.__SKIGAME_CAPTURE__` harness in non-dev builds (always active in `import.meta.env.DEV`).

## Visual Frame-Capture CLI (`npm run capture`)

Use the `playwright-core` capture CLI ([scripts/captureFrames.ts](scripts/captureFrames.ts), replacing the earlier hand-rolled CDP client, + declarative catalog [scripts/captureScenarios.ts](scripts/captureScenarios.ts)) to render deterministic WebGL2 frames and multi-frame contact sheets under headless Chromium:

```bash
# List all registered scenarios and groups
npm run capture -- --list

# Capture an entire group (weather, biomes, action, characters, gates, landmarks, tod, vfx, ui)
npm run capture -- --group weather

# Capture specific scenarios at desktop + portrait viewports into a review directory
npm run capture -- --scenario <id1,id2> --viewport both --out .captures/review
```

Useful flags:
- `--scenario <id[,id2,...]|all>` — filter by scenario ID(s) or run all.
- `--group <group[,...]>` — one or more of `weather`, `biomes`, `action`, `characters`, `gates`, `landmarks`, `tod`, `vfx`, `ui`.
- `--viewport <desktop|portrait|compact-portrait|short-landscape|both>` — override viewport(s).
- `--out <dir>` — output directory (defaults to `.captures/latest`). Writes PNGs, horizontal contact-sheet strips, and `manifest.json`.
- `--chromium <path>` — explicit Chromium / headless-shell executable path.
- `--url <baseUrl>` / `--port <num>` — reuse a running dev server instead of spawning Vite (`DISABLE_HTTPS=1`).

**When to inspect visually:** Whenever changing shaders, terrain, weather/VFX, procedural models, gates, characters, or UI, capture the affected group/scenarios and **open the rendered PNGs and multi-frame contact sheets directly with `read_file`** to check silhouette readability, alpha edges, parallax, lighting/fog, and layout across viewports.

**Chromium discovery (WebGL2 SwiftShader):** The CLI checks `--chromium <path>`, `CHROME_BIN`, `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`, `PATH` (`chromium`, `chromium-browser`, `google-chrome`), and `~/.cache/ms-playwright/` (`chrome` / `chrome-headless-shell`). On NixOS, it resolves missing shared libs (`nspr`, `nss`, `at-spi2-core`, `cups`, `mesa-libgbm`) via `NIX_LD_LIBRARY_PATH` / `/nix/store/*/lib`; if no binary is cached locally, run inside `nix-shell -p chromium`.

**Never commit `.captures/`** (gitignored in [.gitignore](.gitignore)).

## Sprite Asset Pipeline

Storybook 2.5D sprites live as 11 PNG sheets in `src/render/three/assets/` and are processed offline with [scripts/importSpriteStrip.ts](scripts/importSpriteStrip.ts) (powered by `sharp` and `node:util` `parseArgs` via `parseStrictCliArgs`):

```bash
npm run import:sprite -- --in <input-image-or-video> --out src/render/three/assets/<name>.png --preview .captures/<name>-preview.png
```

At build/dev time, [vite.config.ts](vite.config.ts) runs [scripts/assetDownsamplePlugin.ts](scripts/assetDownsamplePlugin.ts) (`sharp`) to downsample/dilate and emit lossless WebP sprite sheets (`?format=webp`) from `src/render/three/assets/` and lossy `q=82` WebP UI artwork (`?q=82&format=webp`) from the 8 JPEGs in `src/ui/assets/` (cached in `node_modules/.cache/skigame-assets`).

Key requirements:
- **Clean alpha & border:** Keep transparent cell padding (`--pad 4` default) so every cell has a completely transparent 1 px outer border (preventing atlas bleed).
- **RGB edge dilation:** Run `--dilate-passes 6` (default) to extend edge RGB into `alpha = 0` texels and eliminate dark/white mipmap fringes. Inspect the `--preview` dark/light sheet and final PNG with `read_file`.
- **Node/headless fallback:** Load PNG/WebP sheets asynchronously in browser code guarded by `typeof document !== 'undefined'`, with an immediate procedural `DataTexture` fallback so Node/Vitest runs never touch DOM APIs.
