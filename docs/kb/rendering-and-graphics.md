---
title: Rendering Pipeline, CDLOD Clipmap Streaming & GPU Resource Tracking
scope: ThreeRenderer, trimmed index.ts barrel, ClipmapDataStore, TerrainClipmap, SceneryCellStreamer, procedural models, sprite animation, VFX, GraphicsTracker/Utils
tags: [rendering, threejs, cdlod, clipmap, lod, shaders, models, sprites, graphics-tracker, scenery, vfx]
source_files:
  - src/render/three/index.ts
  - src/render/three/renderer.ts
  - src/render/three/lightingTypes.ts
  - src/render/three/landmarkTypes.ts
  - src/render/three/landmarkRegistry.ts
  - src/render/three/graphicsTracker.ts
  - src/render/three/graphicsUtils.ts
  - src/render/three/clipmapDataStore.ts
  - src/render/three/clipmapWebGL2Uploader.ts
  - src/render/three/terrainClipmap.ts
  - src/render/three/sceneryCellStreamer.ts
  - src/render/three/scenerySelector.ts
  - src/render/three/trailWindowIterators.ts
  - src/render/three/toonMaterials.ts
  - src/render/three/outlineShader.ts
  - src/render/three/smoothNormals.ts
  - src/render/three/billboardMaterial.ts
  - src/render/three/billboardParticlePool.ts
  - src/render/three/spriteAtlas.ts
  - src/render/three/characterSpriteAtlas.ts
  - src/render/three/spriteAnimation.ts
  - src/render/three/instancePools.ts
  - src/render/three/landmarkStreamer.ts
  - src/render/three/skierRig.ts
  - src/render/three/skierRagdoll.ts
  - src/render/three/presentTierPool.ts
  - src/render/three/backpackStack.ts
  - src/render/three/tossedPresents.ts
  - src/render/three/contactShadows.ts
  - src/render/three/skiTracks.ts
  - src/render/three/carveSprayVfx.ts
  - src/render/three/stumbleBurstVfx.ts
  - src/render/three/goldenGlowShockwaveVfx.ts
  - src/render/three/chimneySmoke.ts
  - src/render/three/rescueHelicopter.ts
  - src/render/three/transitionAngels.ts
  - src/render/three/whiteoutStormVfx.ts
  - src/render/three/skyDome.ts
  - src/render/three/atmosphereLighting.ts
  - src/render/three/snowVfx.ts
  - src/render/three/cameraSync.ts
  - src/render/three/debugOverlay.ts
  - src/render/three/meshFactory.ts
  - src/render/three/models/
last_verified: 2026-12-31
---

# Rendering Pipeline, Terrain Streaming & GPU Tracking

`src/render/three/` is the **sole layer allowed to import `'three'`**. Its public barrel (`src/render/three/index.ts`) is trimmed to export only `ThreeRenderer`, `CAMERA_NEAR_M`, `CAMERA_FAR_M`, `DEFAULT_TERRAIN_STREAM_BUDGET_MS`, `ThreeRendererOptions`, and `ThreeRendererStats` (sole consumer: `src/main.ts`). It consumes `ReadonlySimState` and `EventBus<SimEvents>` read-only and supports `headless: true` construction in Node/Vitest.

## 1. Shared Cycle-Free Types & `ThreeRenderer` (`renderer.ts`)

- **Shared Type Modules:** `lightingTypes.ts` (`SharedLightingUniforms` incl. `uNightProgress`, `uNoiseOriginModXZ/Y`) and `landmarkTypes.ts` (`LandmarkModelDef`, `LandmarkInstanceHandle`, `ChimneyEmitterAnchor`) + `landmarkRegistry.ts` break internal render import cycles cleanly (`architecture.test.ts` verifies 0 cycles).
- **WebGL & Color Setup:** `SRGBColorSpace` + `NoToneMapping`, `pixelRatio = min(dpr, maxPixelRatio)` (`maxPixelRatio` default `2`), `shadowMap.enabled = true`, `shadowMap.type = THREE.PCFSoftShadowMap`, `SHADOW_MAP_SIZE = 2048` (`±48 m × ±56 m` texel-snapped ortho follow-frustum, `+28 m` forward bias, `-6 m` vertical bias). Handles `webglcontextlost` and `webglcontextrestored` (restoring `ClipmapDataStore` textures from CPU mirrors without re-evaluating terrain).
- **Camera (`cameraSync.ts`):** `PerspectiveCamera(vfov, aspect, CAMERA_NEAR_M = 0.25, CAMERA_FAR_M = 750)` with portrait-preserving horizontal FOV from `VisibilityTuning`.
- **`sync(simState, alpha, frameDtSec)` Pipeline:** Reconciles resets/rebases → `syncPerspectiveCamera` + texel-snapped directional shadow frustum → `SkierRig` / `SkierRagdoll` / `BackpackStack` / `RescueHelicopter` / `TransitionAngels` / `TossedPresents` / `ContactShadows` / `SkiTracks` / `SnowVfx` (owning `AtmosphereLighting`) / `WhiteoutStormVfx` / `SkyDome` (clouds, stars, day–night progress; early-Z configured with `renderOrder = 1000`, `depthTest: true`, `depthWrite: false`, `depthFunc: THREE.LessEqualDepth`) / `CarveSprayVfx` / `StumbleBurstVfx` / `GoldenGlowShockwaveVfx` / `ChimneySmoke` / `DebugOverlay3D` → `LandmarkStreamer` → budgeted `ClipmapDataStore` → `TerrainClipmap` (1-draw-call CDLOD quadtree) → `SceneryCellStreamer` (`32 m` decoupled cells) → `InstancePools` → `renderer.render`.

---

## 2. `GraphicsTracker` & `GraphicsUtils`

Every renderable object must go through `GraphicsUtils` (`createMesh`, `createInstancedMesh` with `frustumCulled = false`, `createLine`, `createPoints`, `cloneObject`, `assignMaterial`, `assignGeometry`, `disposeObject`, plus `markAttributeUploadRange` for zero-alloc partial GPU buffer `updateRanges`). `GraphicsTracker` ref-counts geometries, materials, and textures (including `material.userData.trackedTextures` for the 4 `ClipmapDataStore` `DataArrayTexture`s) using **texture-snapshot ref-counting** (`acquireMaterial` snapshots `collectMaterialTextures(...)` onto `entry.textures` on creation / `refCount === 0` so `releaseMaterial` releases exact snapshotted refs even after material mutation) and detects leaks via `runLeakCheck(20, true)`. Static test `graphicsTracker.test.ts` bans raw `new THREE.Mesh/InstancedMesh/Line/Points` outside `graphicsUtils.ts`.

---

## 3. Instanced CDLOD Clipmap & Decoupled Scenery

- **`ClipmapDataStore` (`clipmapDataStore.ts`) & `ClipmapWebGL2Uploader` (`clipmapWebGL2Uploader.ts`):** 5-layer toroidal `256 × 256 × 5` `DataArrayTexture` store (`R32F` heights relative to `clipmapAnchorAbsY`, `RGBA8` normals/masks, `SRGB8_ALPHA8` sRGB-encoded albedo + powder/divider mask, `RGBA8` flow/elevation/Laplacian AO). Hoisted `ClipmapWebGL2Uploader` owns the 4 `DataArrayTexture`s and batches raw WebGL2 `gl.texSubImage3D` uploads with full `UNPACK_*` hygiene, `tex.needsUpdate = true` before `renderer.initTexture(tex)`, and context-loss guards. Uses 256-bit `refinedRowMask`, ascending **L0→L4 cold-boot cascade** (`CASCADE_BOOT_LAG_TEXELS = [128, 72, 32, 28, 24]`, `BOOT_EXACT_CORE_TEXELS = 48`, `BOOT_L1_L2_CORE_TEXELS = 24`), coarse-weighted `DIRTY_LAYER_SCHEDULE = [4, 3, 4, 2, 4, 3, 4, 1, 0]`, zero uploads across fractional `WORLD_REBASED`, and `TerrainFieldView.fieldRevision` / `dirtyRects` / `ackDirtyRects`.
- **`TerrainClipmap` (`terrainClipmap.ts`):** 1-draw-call `InstancedMesh` (`16 × 16` base patch, `MAX_CLIPMAP_PATCHES = 512`, `0` skirts, `receiveShadow = true, castShadow = false`) over 5 power-of-2 LOD tiers (`0.5 m`..`8.0 m`) with top-down synchronized `effectiveRanges` / `effectiveMorphStarts` guaranteeing 0 cracked vertices and 0 uncollapsed odd T-junctions.
- **`SceneryCellStreamer` & `scenerySelector.ts`:** Deterministic `32 m × 32 m` world grid querying authoritative `TerrainFieldView` directly (completely decoupled from CDLOD LOD morphs), respecting `pisteWeight`, `inChasmZone`, `normalY`, landmark clearances, and slope sinking, tracking `lastFieldRevision` to invalidate cells on topology/field updates, and sharing zero-alloc `forEachActiveSegment` / `forEachWindowLandmark` helpers (`trailWindowIterators.ts`) with `LandmarkStreamer`.

---

## 4. Materials, Procedural Models (`models/`), Sprite Sheets (`assets/`) & VFX

- **Toon, Outline & Billboard Shaders:** `toonMaterials.ts` (`3×1` `NearestFilter` gradient map, `terrain-cdlod-snow-toon-v6` vertex Strugar geomorphing + rebase-invariant `NOISE_ORIGIN_MOD_PERIOD = 1024` storybook cel snow shading, wind contour strokes, gouache paper-tooth micro-detail, stratified granite cliffs, glacier ice parallax, snow sparkle, and corduroy), `outlineShader.ts` + `smoothNormals.ts` (clip-clamped inverted-hull outlines, `castShadow = false`; `slalomGateModel.ts` reuses `buildSmoothOutlineVertexShader` / `SMOOTH_OUTLINE_FRAGMENT_SHADER` directly with no duplicate shader), and `billboardMaterial.ts` (cylindrical `+Y` billboards).
- **Procedural 3D Model Library (`src/render/three/models/`, 15 modules):** `proceduralModelUtils.ts`, `skierModels.ts`, `presentModels.ts` (5 gift tiers), `rockModels.ts`, `skiRampModel.ts`, `slalomGateModel.ts`, `gateModelPrimitives.ts` (shared by `trailGateModel.ts` fork/Finish arches and `chapterGateModel.ts` 36-combo modular chapter gates), `folkBuildingPrimitives.ts` (shared by `folkCabinModel.ts` and `folkAFrameModel.ts`), `lanternPostModel.ts`, `folkHelicopterModel.ts`, and `folkSkyTextures.ts` (clouds & sky textures).
- **Sprite Atlases & Animation (`spriteAtlas.ts`, `characterSpriteAtlas.ts`, `spriteAnimation.ts`):** Backed by 11 PNG sprite sheets in `src/render/three/assets/` (`angelSprites.png`, `bearSprites.png`, `bearWalkSprites.png`, `bushSprites.png`, `childSprites.png`, `childBlueSprites.png`, `childOchreSprites.png`, `childTealSprites.png`, `cloudSprites.png`, `snowSprites.png`, `treeSprites.png`), imported offline via `npm run import:sprite` (`scripts/importSpriteStrip.ts`, powered by `sharp`) and downsampled/dilated + transcoded to **lossless WebP** at build/dev time via `scripts/assetDownsamplePlugin.ts` (`?format=webp`). Obsolete procedural bear/child painters were removed from `spriteAtlas.ts` (only tree/shrub/rock procedural fallbacks and frame metadata enums remain).
- **Trait-Driven Entity Dispatch (`instancePools.ts`, `contactShadows.ts`, `models/rockModels.ts`, `models/skiRampModel.ts`):** On-piste hazard pool routing (`tree_billboard` vs. `rock_mesh`), rock sizing (`small` vs. `large`), contact shadow radius multipliers, and ski ramp mesh variants (`gentle`/`standard`/`steep`) resolve purely via declarative `src/content/hazards.ts` trait helpers (`resolveHazardRenderPool`, `resolveHazardRockSize`, `resolveHazardShadowRadiusMult`, `resolveRampTier`) with zero hardcoded entity ID checks.
- **VFX & Shared Pooling Subsystems:**
  - **Option C GPU-Driven Toroidal `SnowVfx` (`snowVfx.ts`) & `AtmosphereLighting` (`atmosphereLighting.ts`):** GPU-driven falling snow (`MAX_SNOW_PARTICLES = 720`) and spindrift (`MAX_SPINDRIFT_PARTICLES = 72`) backed by `snowSprites.png` (2×2 WebP atlas) with `onBeforeCompile` shader key `snow-vfx-gpu-streak-v1`; owns `AtmosphereLighting` for sun/ambient/fog/blizzard-dim transitions.
  - **Transitions & Rescue:** `TransitionAngels` (`angelSprites.png` 4×3 WebP + aura ring), `WhiteoutStormVfx` (fullscreen transition storm overlay), and `RescueHelicopter` (hoist rope & rotor animation tied to `AirliftState`).
  - **Shared Pools & Effects:** `BillboardParticlePool` (`billboardParticlePool.ts`: `createSoftPuffTexture`, `orientCameraOffsetBillboard`, shared by `CarveSprayVfx`, `StumbleBurstVfx`, and `TransitionAngels`), `PresentTierInstancedPool` (`presentTierPool.ts`, shared by `BackpackStack` and `TossedPresents`), `ContactShadows` (`MAX_SHADOWS = 1024`, plus `DeliveryChildPlacementCache` shared with `InstancePools`), `SkierRagdoll`, `GoldenGlowShockwaveVfx`, `ChimneySmoke` (anchors from `LandmarkModelDef.smokeAnchors`), `SkiTracks`, `LandmarkStreamer`, `InstancePools`, and `DebugOverlay3D`.

---

## 5. Gotchas / Don't Break

- Always import `ThreeRenderer` via `src/render/three/index.ts`; keep internal modules imported directly to avoid barrel re-export bloat and accidental cycles.
- Never add world-space shader detail without `uNoiseOriginModXZ/Y` (`NOISE_ORIGIN_MOD_PERIOD = 1024`).
- Never omit `tex.needsUpdate = true` before `renderer.initTexture(tex)` or switch `DataArrayTexture` incremental uploads off raw `gl.texSubImage3D`.
- Never enable `frustumCulled = true` on streaming `InstancedMesh` pools, `TerrainClipmap`, `SkyDome`, or VFX pools.
- Never set `castShadow = true` on billboards, outline hulls, glow meshes, or terrain.
- Keep `ThreeRenderer` Node-safe (`headless: true`).
