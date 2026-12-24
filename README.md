# Ski Game

A 3rd-person cel-shaded cartoon downhill skiing game built with **TypeScript**, **Three.js (`^0.181.0`)**, **Vite (`^7.2.0`)**, **Vitest (`^4.0.0`)**, and **Jolt Physics WASM (`^1.1.2`)**. Ski down procedurally generated mountain trails across a 12-level campaign (**Alpine Journey**, default) or **Endless Slopes** (240 s day–night cycle), collect presents, trigger Golden Glow slalom gates, deliver gifts to waiting children for combo multipliers and daylight bonuses, and dodge boulders, trees, blizzards, and patrolling bears.

## Features

- **Alpine Journey Campaign & Endless Slopes:** 12 curated campaign chapters with finite-depth branching trees and 3-way **Goal Stage** choice gates, plus Endless Slopes with progressive difficulty across 5 stages (`Powder Bowl Meadow`, `Sunny Blue Run`, `Granite Gorge`, `Icy Black Diamond`, `Blizzard Ridge`) driven by up-locked Yaw-Pitch-Bank splines and `TrailLookaheadTree`.
- **Headless World-Space Simulation (`src/sim/`):** Fixed-timestep 60 Hz True-3D ski physics (`SkiPhysics` + quarantined Jolt WASM contact solver), `O(1)` warm-started `MountainSurfaceSampler`, sliding `TrailWindow`, and 128 m translation-only floating-origin rebasing—completely decoupled from Three.js and DOM globals.
- **Pooled Cartoon Renderer (`src/render/three/`):** 1-draw-call `0.5 m` instanced CDLOD terrain clipmap (`ClipmapDataStore` + `TerrainClipmap`), decoupled `32 m` `SceneryCellStreamer`, cel-shaded procedural 3D models (`models/`), 2.5D animated sprite sheets (`assets/`), Option C GPU-driven snow VFX, and reference-counted GPU tracking via `GraphicsTracker` / `GraphicsUtils`.
- **Storybook HUD, Controls & QA Drawer (`src/ui/`):** Starts on a carved-wood storybook cover; supports Push-Off launches (`Space`/`Enter`/`W`/`↑` or forward swipe), carving (`A`/`D` or `←`/`→`), snowplow braking (`S`/`↓`), touch/pointer drag, mobile accelerometer/tilt steering (iOS/iPadOS Safari permission flow + Android sensors), shortcuts (`B` blizzard, `G` 3D debug draw, `P` telemetry, `Esc` pause), and an optional `?dev=1` `DevPanel` QA drawer.

## Getting Started

```bash
npm install
npm run dev
```

### HTTPS & Testing on Mobile Devices (iPhone, iPad, Android)

Mobile browsers restrict `DeviceOrientationEvent` and `DeviceMotionEvent` sensors to **HTTPS secure contexts**.

- **`npm run dev`** and **`npm run preview`** automatically serve over **HTTPS** (`host: true`) so you can open the printed LAN URL (`https://<your-lan-ip>:5173/skigame/`) directly from an iPhone, iPad, or Android device on the same Wi-Fi network.
- On first run, `scripts/httpsCert.ts` generates a 90-day self-signed ECDSA certificate cached in `.certs/` (gitignored) with SANs for `localhost`, `127.0.0.1`, `::1`, and your active LAN IPv4 addresses. Accept the browser's local certificate warning to proceed, or supply a locally trusted cert (e.g., via `mkcert`) using `HTTPS_KEY` and `HTTPS_CERT`.
- Set `DISABLE_HTTPS=1` if you explicitly need plain HTTP locally. Production deployments on GitHub Pages are served over HTTPS automatically.

### Scripts

- `npm run dev` — Start the Vite development server (HTTPS by default; `DISABLE_HTTPS=1` for plain HTTP)
- `npm run build` — Build for production (`dist/`)
- `npm run preview` — Preview the production bundle locally
- `npm run typecheck` — Run strict TypeScript typechecking across `src/` and `scripts/*.ts`
- `npm run test:fast` — Run fast Vitest suites in Node (excludes soak suites)
- `npm run test:soak` — Run serial 50 km simulation and clipmap streaming soak suites
- `npm run test:run` — Run the full Vitest suite (fast + soak)
- `npm run import:sprite` — Offline sprite-strip importer CLI (`scripts/importSpriteStrip.ts`)
- `npm run capture` — Deterministic headless Chromium WebGL2 screenshot CLI (`scripts/captureFrames.ts`)

## Architecture

- Start with [AGENTS.md](./AGENTS.md) for quick-start commands, hard invariants, and workflows.
- Browse [docs/kb/INDEX.md](./docs/kb/INDEX.md) for the full, up-to-date project Knowledge Base covering layer boundaries, physics/simulation, terrain generation, CDLOD rendering, content/UI, and testing.
- See [DESIGN.md](./DESIGN.md) for the original aspirational architecture and design specification.
