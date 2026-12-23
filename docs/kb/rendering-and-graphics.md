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
  - src/render/three/terrainClipmap.ts
  - src/render/three/sceneryCellStreamer.ts
  - src/render/three/scenerySelector.ts
  - src/render/three/toonMaterials.ts
  - src/render/three/outlineShader.ts
  - src/render/three/smoothNormals.ts
  - src/render/three/billboardMaterial.ts
  - src/render/three/spriteAtlas.ts
  - src/render/three/characterSpriteAtlas.ts
  - src/render/three/spriteAnimation.ts
  - src/render/three/instancePools.ts
  - src/render/three/landmarkStreamer.ts
  - src/render/three/skierRig.ts
  - src/render/three/skierRagdoll.ts
  - src/render/three/backpackStack.ts
  - src/render/three/tossedPresents.ts
  - src/render/three/contactShadows.ts
  - src/render/three/skiTracks.ts
  - src/render/three/carveSprayVfx.ts
  - src/render/three/stumbleBurstVfx.ts
  - src/render/three/goldenGlowShockwaveVfx.ts
  - src/render/three/chimneySmoke.ts
  - src/render/three/rescueHelicopter.ts
  - src/render/three/skyDome.ts
  - src/render/three/snowVfx.ts
  - src/render/three/cameraSync.ts
  - src/render/three/debugOverlay.ts
  - src/render/three/meshFactory.ts
  - src/render/three/models/
last_verified: 2026-12-20
---

# Rendering Pipeline, Terrain Streaming & GPU Tracking

`src/render/three/` is the **sole layer allowed to import `'three'`**. Its public barrel (`src/render/three/index.ts`) is trimmed to export only `ThreeRenderer`, `CAMERA_NEAR_M`, `CAMERA_FAR_M`, `DEFAULT_TERRAIN_STREAM_BUDGET_MS`, `ThreeRendererOptions`, and `ThreeRendererStats` (sole consumer: `src/main.ts`). It consumes `ReadonlySimState` and `EventBus<SimEvents>` read-only and supports `headless: true` construction in Node/Vitest.

## 1. Shared Cycle-Free Types & `ThreeRenderer` (`renderer.ts`)

- **Shared Type Modules:** `lightingTypes.ts` (`SharedLightingUniforms` incl. `uNightProgress`, `uNoiseOriginModXZ/Y`) and `landmarkTypes.ts` (`LandmarkModelDef`, `LandmarkInstanceHandle`, `ChimneyEmitterAnchor`) + `landmarkRegistry.ts` break internal render import cycles cleanly (`architecture.test.ts` verifies 0 cycles).
- **WebGL & Color Setup:** `SRGBColorSpace` + `NoToneMapping`, `pixelRatio = min(dpr, 2)`, `shadowMap.enabled = true`, `shadowMap.type = THREE.PCFSoftShadowMap`, `SHADOW_MAP_SIZE = 2048` (`±48 m × ±56 m` texel-snapped ortho follow-frustum, `+28 m` forward bias, `-6 m` vertical bias). Handles `webglcontextlost` and `webglcontextrestored` (restoring `ClipmapDataStore` textures from CPU mirrors without re-evaluating terrain).
- **Camera (`cameraSync.ts`):** `PerspectiveCamera(vfov, aspect, CAMERA_NEAR_M = 0.25, CAMERA_FAR_M = 750)` with portrait-preserving horizontal FOV from `VisibilityTuning`.
- **`sync(simState, alpha, frameDtSec)` Pipeline:** Reconciles resets/rebases → `syncPerspectiveCamera` + texel-snapped directional shadow frustum → `SkierRig` / `SkierRagdoll` / `BackpackStack` / `RescueHelicopter` / `TossedPresents` / `ContactShadows` / `SkiTracks` / `SnowVfx` / `SkyDome` (clouds, stars, day–night progress) / `CarveSprayVfx` / `StumbleBurstVfx` / `GoldenGlowShockwaveVfx` / `ChimneySmoke` / `DebugOverlay3D` → `LandmarkStreamer` → budgeted `ClipmapDataStore` → `TerrainClipmap` (1-draw-call CDLOD quadtree) → `SceneryCellStreamer` (`32 m` decoupled cells) → `InstancePools` → `renderer.render`.

---

## 2. `GraphicsTracker` & `GraphicsUtils`

Every renderable object must go through `GraphicsUtils` (`createMesh`, `createInstancedMesh` with `frustumCulled = false`, `createLine`, `createPoints`, `cloneObject`, `assignMaterial`, `assignGeometry`, `disposeObject`). `GraphicsTracker` ref-counts geometries, materials, and textures (including `material.userData.trackedTextures` for the 4 `ClipmapDataStore` `DataArrayTexture`s) and detects leaks via `runLeakCheck(20, true)`. Static test `graphicsTracker.test.ts` bans raw `new THREE.Mesh/InstancedMesh/Line/Points` outside `graphicsUtils.ts`.

---

## 3. Instanced CDLOD Clipmap & Decoupled Scenery

- **`ClipmapDataStore` (`clipmapDataStore.ts`):** 5-layer toroidal `256 × 256 × 5` `DataArrayTexture` store (`R32F` heights relative to `clipmapAnchorAbsY`, `RGBA8` normals/masks, `SRGB8_ALPHA8` sRGB-encoded albedo + powder/divider mask, `RGBA8` flow/elevation/Laplacian AO). Sets `tex.needsUpdate = true` before `renderer.initTexture(tex)`, uses raw WebGL2 `gl.texSubImage3D` with full `UNPACK_*` hygiene and 256-bit `refinedRowMask`, performs zero uploads across fractional `WORLD_REBASED`, and consumes `TerrainFieldView.fieldRevision` / `dirtyRects` / `ackDirtyRects`.
- **`TerrainClipmap` (`terrainClipmap.ts`):** 1-draw-call `InstancedMesh` (`16 × 16` base patch, `MAX_CLIPMAP_PATCHES = 512`, `0` skirts, `receiveShadow = true, castShadow = false`) over 5 power-of-2 LOD tiers (`0.5 m`..`8.0 m`) with top-down synchronized `effectiveRanges` / `effectiveMorphStarts` guaranteeing 0 cracked vertices and 0 uncollapsed odd T-junctions.
- **`SceneryCellStreamer` & `scenerySelector.ts`:** Deterministic `32 m × 32 m` world grid querying authoritative `TerrainFieldView` directly (completely decoupled from CDLOD LOD morphs), respecting `pisteWeight`, `inChasmZone`, `normalY`, landmark clearances, and slope sinking.

---

## 4. Materials, Procedural Models (`models/`), Sprite Sheets (`assets/`) & VFX

- **Toon, Outline & Billboard Shaders:** `toonMaterials.ts` (`3×1` `NearestFilter` gradient map, `terrain-cdlod-snow-toon-v3` vertex Strugar geomorphing + rebase-invariant `NOISE_ORIGIN_MOD_PERIOD = 1024` micro-detail + stratified granite cliffs + ice specular + snow sparkle + corduroy), `outlineShader.ts` + `smoothNormals.ts` (clip-clamped inverted-hull outlines, `castShadow = false`), and `billboardMaterial.ts` (cylindrical `+Y` billboards).
- **Procedural 3D Model Library (`src/render/three/models/`, 13 modules):** `proceduralModelUtils.ts`, `skierModels.ts`, `presentModels.ts` (5 gift tiers), `rockModels.ts`, `skiRampModel.ts`, `slalomGateModel.ts`, `trailGateModel.ts` (fork gates & Goal Stage Finish arch), `chapterGateModel.ts` (modular chapter gates combining 3 interchangeable horizontal headers — `trussGable`, `mountainPediment`, `alpineHorn` — with 4 carved bear/owl/badger/fox vertical supports for 36 combinations), `folkCabinModel.ts`, `folkAFrameModel.ts`, `lanternPostModel.ts`, `folkHelicopterModel.ts`, and `folkSkyTextures.ts` (clouds & sky textures).
- **Sprite Atlases & Animation (`spriteAtlas.ts`, `characterSpriteAtlas.ts`, `spriteAnimation.ts`):** Backed by 9 PNG sprite sheets in `src/render/three/assets/` (`bearSprites.png`, `bearWalkSprites.png`, `bushSprites.png`, `childSprites.png`, `childBlueSprites.png`, `childOchreSprites.png`, `childTealSprites.png`, `cloudSprites.png`, `treeSprites.png`), generated/updated via `npm run import:sprite` (`scripts/importSpriteStrip.ts`).
- **Additional Subsystems:** `RescueHelicopter` (hoist rope & rotor animation tied to `AirliftState`), `SkierRagdoll` (wipeout tumble articulation), `GoldenGlowShockwaveVfx` (2× shockwave ring & badge), `StumbleBurstVfx`, `ChimneySmoke` (anchors from `LandmarkModelDef.smokeAnchors`), `CarveSprayVfx`, `SnowVfx`, `SkiTracks`, `ContactShadows`, `BackpackStack`, `TossedPresents`, `LandmarkStreamer`, `InstancePools`, and `DebugOverlay3D`.

---

## 5. Gotchas / Don't Break

- Always import `ThreeRenderer` via `src/render/three/index.ts`; keep internal modules imported directly to avoid barrel re-export bloat and accidental cycles.
- Never add world-space shader detail without `uNoiseOriginModXZ/Y` (`NOISE_ORIGIN_MOD_PERIOD = 1024`).
- Never omit `tex.needsUpdate = true` before `renderer.initTexture(tex)` or switch `DataArrayTexture` incremental uploads off raw `gl.texSubImage3D`.
- Never enable `frustumCulled = true` on streaming `InstancedMesh` pools, `TerrainClipmap`, `SkyDome`, or VFX pools.
- Never set `castShadow = true` on billboards, outline hulls, glow meshes, or terrain.
- Keep `ThreeRenderer` Node-safe (`headless: true`).
