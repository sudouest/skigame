---
title: Physics, Simulation, Camera, Creatures & Layout Engine
scope: SkiSimulation + 4 collaborators, CampaignController, SkiPhysics, JoltContactSolver, CameraRig, CreatureSystem, LayoutEngine, EntityPools, coordinate conventions
tags: [physics, simulation, ski-physics, camera, creatures, layout, pacing, collisions, airlift, pools]
source_files:
  - src/sim/contracts.ts
  - src/sim/skiSimulation.ts
  - src/sim/skiSimulationQa.ts
  - src/sim/transitionCurves.ts
  - src/sim/daylightClockController.ts
  - src/sim/levelTransitionController.ts
  - src/sim/collisionSystem.ts
  - src/sim/airliftController.ts
  - src/sim/campaignController.ts
  - src/sim/lookaheadTree.ts
  - src/sim/skiPhysics.ts
  - src/sim/cameraRig.ts
  - src/sim/creatureSystem.ts
  - src/sim/layoutEngine.ts
  - src/sim/entityPools.ts
  - src/sim/surfaceSampler.ts
  - src/sim/physics/worldContactSolver.ts
  - src/sim/physics/joltRuntime.ts
  - src/sim/physics/joltContactSolver.ts
last_verified: 2026-12-24
---

# Physics, Simulation, Camera, Creatures & Layout Engine

## 1. Coordinate & Angle Conventions (`src/sim/contracts.ts`)

- **World Space `(X, Y, Z)`:** Right-handed, `+Y` up. Authoritative state for all entities, camera, and collisions (1:1 with Three.js).
- **Heading / Yaw (`yawRad`, `headingRad`):** `0` faces `-Z`; positive `+yaw` rotates **CCW around `+Y`** (matches `THREE.Object3D.rotation.y`):
  - `forwardXZ = (-sin(yaw), 0, -cos(yaw))`
  - `rightXZ   = ( cos(yaw), 0, -sin(yaw))`
  - Steering left (`steer < 0`) increases `headingRad`.
- **Pitch (`pitchRad`):** Euler `'YXZ'` local `+X` rotation; `pitchRad < 0` points downhill (`forwardY = sin(pitchRad) < 0`).
- **Bank (`bankRad`):** Lateral terrain roll around forward tangent `T(s)`.

---

## 2. `SkiSimulation` Coordinator & Headless Collaborators

`SkiSimulation` (`src/sim/skiSimulation.ts`) is the single source of truth for game mode, campaign level, fork mode, auto-timer, debug draw, and run state. It delegates domain logic to **5 focused, headless, zero-allocation collaborators**:

| Collaborator | Responsibility |
| :--- | :--- |
| **`CampaignController`** (`campaignController.ts`) | Tracks the 12-level Alpine Journey progression, level stats, Goal Stage state, and campaign sunset progress mapping. |
| **`DaylightClockController`** (`daylightClockController.ts`) | Runs campaign countdowns, `sunset` mode accelerating clock (`SUNSET_CLOCK_TUNING`), endless 240 s day–night cycle, dawn sweeps, QA ratio scrubbing, and delivery time bonuses (capped at `maxTimeSec`). |
| **`LevelTransitionController`** (`levelTransitionController.ts`) | Pure data state machine for timeout (`closing` → `hold` → `opening`) and arrival banner transitions, plus seamless Goal Stage gate deduplication (`GOAL_GATE_ENTERED`, `LEVEL_TIMED_OUT`). Opacity curves and copy live strictly in `src/ui/hudFormatting.ts`. |
| **`CollisionSystem`** (`collisionSystem.ts`) | Owns `hazardGrid` (16 m) and `presentGrid` (16 m) (no `deliveryGrid`), present pickups with Golden Glow 2× point locking, delivery zone auto-tosses & bonuses, slalom gate Golden Glow activation (`6.0 s`), structure box-collider checks, hazard/creature collisions, and `triggerImpact` (`stumble` / `wipeout`). |
| **`AirliftController`** (`airliftController.ts`) | Runs local wipeout recovery and off-piste / chasm Helicopter Airlift state machine (`approach` → `hoist` → `transit` → `dropoff` → `depart`), emitting `PLAYER_RECOVERED` and supporting `shiftOrigin`. |

Supporting headless helpers extracted from `SkiSimulation`:
- **`src/sim/skiSimulationQa.ts`:** Deterministic QA/capture helpers (`QASeekFeature`, `QAWhiteoutPhase`, `setClockElapsedRatioForQA`, `seekFeatureForQA`, `jumpToGoalStageForQA`, etc.) consumed by `DevPanel` and `src/captureHarness.ts`.
- **`src/sim/transitionCurves.ts`:** Pure transition whiteout & angel-drop curves (`evaluateWhiteoutClosingIntensity`, `evaluateWhiteoutOpeningFrame`, `evaluateWhiteoutTailIntensity`, `evaluateAngelCameraWeight`), re-exported via `src/sim/contracts.ts`.

### Push-Off, Step Order & Impact Rules

- **Push-Off State (`PushOffState`):** Campaign level starts (`awaitingStartPushOff`, `175 m` entry segment) and Goal Stage stops (`goalPushedOff`) wait cleanly for a push-off input (keyboard `Space`/`Enter`/`W`/`Up` or forward swipe) before accelerating into play.
- **Step Pipeline (`SkiSimulation.step`):** Clamps `dt` to `[0, 0.05]`, ticks transition state (`closing`/`hold`/`opening`), handles push-off waiting, ticks `DaylightClockController`, decays timers (`invulnerableTimerSec`, `goldenGlowRemainingSec`), runs `SkiPhysics.stepSkiing` / `stepWipeout` or `AirliftController`, steps `CreatureSystem` / `tossedPresents` / `skiTracks` / `deliveryZones`, runs `CollisionSystem` checks (skipped during wipeout/airlift), advances `TrailWindow`, damps weather, updates `CameraRig`, checks `WORLD_REBASE_THRESHOLD_M (128)`, and updates `DebugDrawBuffer` if enabled.
- **Impacts & Gifts:** `scoreAttack` and `livesRemaining` were **removed**. `boulder_small` causes a `stumble` dropping 1 gift (`0.58` speed retention); lethal hazards (`boulder_large`, `pine_tree`), cabin structures, and `bear_patrol` cause a full `wipeout` dropping `'all'` carried gifts (`0` speed retention) followed by local recovery or Helicopter Airlift.
- **Golden Glow (`GOLDEN_GLOW_TUNING`):** Skiing through a slalom gate activates/refreshes `6.0 s` of Golden Glow, locking `2×` base points onto gifts picked up while glowing (time bonuses stay `1×`).

### Pooled Entity Capacities (`src/sim/entityPools.ts`, `src/sim/contracts.ts`)

| Pool | Capacity | Spatial Grid Cell | Rebase Shift | Notes |
| :--- | :---: | :---: | :---: | :--- |
| `hazards` | `512` | `16 m` (`hazardGrid`) | Yes | Swap-remove by `segmentId` |
| `presents` | `640` | `16 m` (`presentGrid`) | Yes | 5 tiers (`gift_common`..`gift_deluxe`) with locked points & bonus seconds |
| `tossedPresents` | `64` | — | Yes (prev+curr) | Parabolic arc (`delivery` / `scatter`) |
| `deliveryZones` | `48` | — *(scanned directly)* | Yes | `deliveryGrid` removed; direct loop over active slots |
| `creatures` | `48` | — | Yes (prev+curr) | `bear_patrol` with `hintSegId`/`hintS` + `patrolDir` |
| `skiTracks` | `256` | — | Yes | Ring buffer (`head`, `count`, `capacity`) |
| `ramps` | `64` | — | Yes | `MAX_RAMPS = 64` (gentle, standard, steep) |
| `slalomGates` | `64` | — | Yes | `MAX_SLALOM_GATES = 64` (Golden Glow triggers) |
| `structures` | `64` | — | Yes | Oriented box colliders (`folk_log`, `folk_aframe` cabins) |

---

## 3. True-3D Ski Physics Stack (`SkiPhysics` + Quarantined Jolt WASM)

The physics stack splits into **Layer A (`SkiPhysics`, `src/sim/skiPhysics.ts`)** and **Layer B (quarantined Jolt Physics WASM behind `WorldContactSolver`)**:

- **Layer A (`SkiPhysics`):** True 3D orthonormal tangent-plane basis `(fHat, rHat ⊥ nHat)`, exact 3D tangential gravity, per-character `minSpeed` force-limited pole propulsion (`poleMaxAccelMps2`, yielding on steep uphills into stall-to-walk recovery), anisotropic edge-bite saturation & energy-conserving carve redirection, `packed`/`powder`/`ice`/`rock` surface dynamics (`stumbleGuard`, `powderFloat`, `airBoost`, `iceGrip` perks), continuous restoring torque (`80°`–`115°`, suppressed near safe off-piste `fallLine`), Goal Stage coast/stop/re-glide handling, snowplow braking, dt-invariant convex crest detachment (`0.07 s` hysteresis), directional ramp lip launch with high-speed saturation, surface-split landing severity, solid 3D wipeout tumble (`stepWipeout`), and `SkiTracks` tangent-plane `rightY` projection.
  - Note: Core feel constants are centralized in `SKI_FEEL_TUNING` (`src/content/gameplayTuning.ts`). Mid-run manual jumping is disabled in `InputManager` (push-off replaces jump binding); ramps drive aerial launches.
- **Layer B (`src/sim/physics/`):**
  - `worldContactSolver.ts`: Pure headless, zero-alloc Layer B interface.
  - `joltRuntime.ts`: `DisposableScope` (LIFO cleanup, `0 B` leak verified) and DI `JoltRuntime` (`maxWorldSlots = 32`, zero `getInstance()` singletons).
  - `joltContactSolver.ts`: Rolling `64×64 @ 0.5 m` `HeightFieldShape` (`[-128, +128]` relative to `patchCenterY`, curvature-driven adaptive sub-rect `SetHeights`), `CharacterVirtual` (`mMaxSlopeAngle = 52°`), active local body bubble (cylinders, box cabins, convex-hull ramp wedges, kinematic capsule bears, fork V-wedge nose), `SetPosition`-only origin rebase, and direct `PoolSwapRemoveCallback` → `onPoolSlotRemoved(kind, removedIdx, movedFromIdx)` slot pruning/remapping wired from `EntityPools` through `SkiSimulation`.

---

## 4. `CameraRig` (`src/sim/cameraRig.ts`)

Computes world-space `prevCamera` / `currCamera` headlessly with zero allocations:
- Blends chase yaw between `downhillYaw` and `skier.headingRad` (stronger heading follow off-piste).
- 25 m look-ahead crest probe lifts camera and pitches look-at down over convex brows.
- Hard-clamps `posY >= actualCamGroundY + 2.0` and front-face terrain plane clearance.
- Shared gate, canopy, cabin, and hazard clearance bounds live in `src/content/cameraClearance.ts` (`HazardDef.cameraBounds`, `SegmentLandmarkRequirement.overheadClearanceY`), verified against rendered `Box3` bounds by `cameraClearanceParity.test.ts` and enforced on every tick of `soak50km.test.ts`.
- Predictive zero-alloc sightline lift (`obstacleLiftM`, clamped `0..7.0 m`, asymmetric damping `up: 6.5 / down: 2.2`, short-circuited during airlift/angel descent) elevates over cabin roofs (`StructurePoolView`), tall hazards (`HazardPoolView` via `resolveHazardCameraEnvelope`, `height >= 1.2 m`), and off-piste forest canopies (`pisteWeight` at skier, midpoint, and camera where `normalY >= 0.65`, targeting `9.8 m`; skips upstream midpoint/camera probes behind `s = 0` when `trailWindow.prev === null` while on-piste), pitching `lookAtY` down by `-0.28 * max(0, obstacleLiftM - gateDuckM)`.
- Smart overhead pass-under (`gateDuckM`, damped `up: 9.0 / down: 3.5` across active `TrailWindowView` slots for `forkArch` or any landmark with `overheadClearanceY`, smoothly suppressed during helicopter airlift) lowers under the hanging signboard (`lm.worldY + computeGateCameraClearHeightM(halfSpan)`) or `lm.worldY + lm.overheadClearanceY` with a hard post-damp ceiling before the final terrain floor clamp (`actualCamGroundY + 2.0` and front-face clearance) so the camera never clips snow on steep gates or snaps down during airlift transit.
- Pushes out of solid cabin OBBs (`StructurePoolView`) using soft pre-damp (`1.45 m` horiz / `1.25 m` top) and hard post-damp (`0.95 m` horiz / `0.85 m` top) margins, smooth continuous skier-side bias, `0.45 m` roof/side face hysteresis, and post-push terrain/front-face height re-clamps (never pushes downward).
- Derives FOV from `VisibilityTuning` (`src/content/visibilityTuning.ts`) with speed FOV boost and carve roll.

---

## 5. `CreatureSystem` (`src/sim/creatureSystem.ts`)

Implements `bearPatrol` (`bear_patrol`) behind an **85 m sleep gate** (`CREATURE_ACTIVE_RANGE_SQ = 85²`) with single-sample surface reuse (`<= 1` `sampleSurface`/tick per active bear unless displacement `> 0.25 m`):
- `IDLE` → `TELEGRAPH` (within `warningRange`, emits one-shot `CREATURE_TELEGRAPH` with `edgeSide`) → `ATTACK` (lateral patrol across piste) → `RECOVER` → `ATTACK`.

---

## 6. `SegmentPacingPlan`, `LayoutEngine` & `PacingDirector` (`src/sim/segmentPacing.ts`, `src/sim/layoutEngine.ts`, `src/sim/layout/*`)

Single-owner immutable `SegmentPacingPlan` flows from `TrailWindow` → `TrailSpine` → `TrailSegment` → `LayoutEngine` (legacy `PacingExperimentMode` is retired):
- **`segmentPacing.ts`:** Owns the length-2 Tier-1 shuffle-bag cooldown ring (`applyTier1CooldownWeights`), uniform `ChapterPhase` arc (`opening -> escalation -> climax -> finale`), unified `SegmentRhythmPlan` (2-zone blueprint, sunlit `RelaxVista`, and O(1) `PeakFade` cushions for crevasse/steep-ramp landings), non-contradictory fork contracts (`big_air`, `safe_breather`, `express_cut`), band-calibrated analytical jump reachability (`CourierReachabilityEnvelope`), and 5 terrain-coupled micro-setpieces.
- **`layoutEngine.ts` + 10 acyclic modules under `src/sim/layout/`:** Thin facade orchestrating `LayoutBakeContext`, unified `SegmentClearanceLedger` (occupation grid, ramp/delivery/setpiece/pinch/spur/PeakFade exclusion windows), `PacingDirector`, and salted per-track sub-RNGs (`deliveryAndGoalTrack.ts`, `sideSpurTrack.ts`, `crevasseAndHalfpipeTrack.ts`, `microSetpieceTrack.ts`, `rampAndAerialTrack.ts`, `hazardPresentCreatureTrack.ts`, `speedPatchTrack.ts`). All content lookups dispatch through declarative `src/content/` traits (`placementRole`, `tier`, `yawMode`, `role`, `PresentTier`) rather than hardcoded entity IDs.

Called via `TrailWindow`'s `onSegmentCreated` hook after `rebuildElevationSpines()` so placements sample the final `MountainField.evaluate(wx, wz)`:
1. **Delivery Zones (`deliveryAndGoalTrack.ts`, `pacingDirector.ts`):** Guarantees `150–220 m` spacing across segment/fork seams (accelerating when bag fill `>= 75%`), attaching cabin/lantern `SegmentLandmarkRequirement`s and cabin `LandmarkColliderSpec` box colliders (`structures` pool).
2. **Ski Ramps & Aerial Gift Arcs (`rampAndAerialTrack.ts`):** Weighted selection across ramp tiers (`gentle`, `standard`, `steep`) with matching parabolic floating gift arcs, `triggersPeakFadeCushion` buffers, and band-calibrated landing clearance windows.
3. **Slalom Flag Gates (`hazardPresentCreatureTrack.ts`):** Evaluates slots against `slalomGateChance` for Golden Glow gates.
4. **Hazards, Presents & Bears (`hazardPresentCreatureTrack.ts`, `crevasseAndHalfpipeTrack.ts`, `sideSpurTrack.ts`, `microSetpieceTrack.ts`):** Weighted trait-driven spawning respecting `safeX` clearance (`>= 2.5 m + radius`), post-brow blind pockets (`[brow, brow + 26]`), ramp landing zones, and the `50 m` pre-fork runway.

---

## 7. Gotchas / Don't Break

- **Always call `sim.dispose()`:** Releases the `JoltContactSolver` `DisposableScope` and `JoltRuntime` world slot (`maxWorldSlots = 32`).
- **Always invalidate `physics` surface cache** after teleports, resets, segment pruning, or origin rebasing.
- **Never retain `EventBus` payload references** across ticks — payloads are reused scratch objects.
- **Keep `sunset` mode intact** unless migrating `SUNSET_CLOCK_TUNING`, `gameover` clock-exhaustion tests, and `sunsetAndAirlift.test.ts` (9 test suites exercise it today; `scoreAttack` / `livesRemaining` are already removed).
