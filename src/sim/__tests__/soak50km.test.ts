import { describe, expect, it } from 'vitest';
import {
  CAMERA_STRUCTURE_CLEARANCE_SPECS,
  computeGateCameraClearHeightM,
  computeGateHalfSpanM,
  GATE_CLEARANCE_SPECS,
} from '../../content/cameraClearance';
import { getAllStages } from '../../content/stages';
import { FIXED_DT } from '../../core/fixedLoop';
import { angleDelta, clamp } from '../../core/math';
import {
  createMutablePlayerIntent,
  createSpineFrameOut,
  createSurfaceSample,
} from '../contracts';
import { computeMinFrontFaceY } from '../cameraRig';
import { resolveDefaultPhysicsRuntime } from '../physics/joltRuntime';
import { SkiSimulation } from '../skiSimulation';

describe('50 km Headless PCG & Simulation Soak Test', () => {
  it('simulates 50+ km across 80+ forks with zero safeX lethal overlaps, zero NaNs, O(1) counts, and Delivery Zone cadence', () => {
    const sim = new SkiSimulation({ seed: 2026, skierId: 'skier_fox' });
    const intent = createMutablePlayerIntent();

    let forkCount = 0;
    const seenSegmentIds = new Set<number>();
    const seenStageIds = new Set<string>();
    const checkedHazardSegments = new Set<number>();
    const deliveryCadences: number[] = [];
    const intraSegmentCadences: number[] = [];

    // Track delivery distance along each branch path via segment graph
    const segLastDeliveryS = new Map<number, number>();
    const segLengthMap = new Map<number, number>();

    let maxActiveHazards = 0;
    let maxActivePresents = 0;
    let maxActiveZones = 0;
    let maxActiveCreatures = 0;
    let maxActiveStructures = 0;
    let maxActiveSlalomGates = 0;
    let maxActiveRamps = 0;
    let maxActiveDecks = 0;
    let maxActiveTossed = 0;
    let maxCachedSceneryCells = 0;
    let maxShapeCacheSize = 0;
    let wasmAfterWarmup: number | null = null;
    const runtime = resolveDefaultPhysicsRuntime();
    const simInternals = sim as unknown as {
      sceneryStore: { cachedCellCount: number };
      contactSolver: { shapeCache?: Map<string, unknown> };
      pacingDirector: { endDeliveryGapBySegment: Map<number, number> };
      mountainField: { clearanceCache: { clearScaleCache: Map<number, unknown> } };
      trailWindow: { goalExitGhostIds: Set<number> };
    };
    let checkedStructureCount = 0;
    let checkedGatePassCount = 0;
    let ticksSinceAirlift = 999;
    let maxAbsVelY = 0;
    let maxUpwardVelY = 0;
    let maxSpeed3d = 0;

    sim.eventBus.on('FORK_ENTERED', () => {
      forkCount++;
    });

    const sampleScratch = createSurfaceSample();
    const frameScratch = createSpineFrameOut();
    const maxTicks = 180000;
    let lastCheckedSegmentId = -1;

    for (let tick = 0; tick < maxTicks; tick++) {
      const st = sim.getState();
      if (st.distanceM >= 50500 && forkCount >= 80) {
        break;
      }

      // Inspect newly baked segments for hard PCG invariants when segment window advances
      if (st.trailWindow.curr.id !== lastCheckedSegmentId) {
        lastCheckedSegmentId = st.trailWindow.curr.id;
        const windowSegs = [
          st.trailWindow.prev,
          st.trailWindow.curr,
          st.trailWindow.nextLeft,
          st.trailWindow.nextRight,
        ];
        for (let w = 0; w < windowSegs.length; w++) {
          const seg = windowSegs[w];
          if (!seg) continue;
          seenSegmentIds.add(seg.id);
          seenStageIds.add(seg.stageId);
          segLengthMap.set(seg.id, seg.length);

          if (!checkedHazardSegments.has(seg.id)) {
            checkedHazardSegments.add(seg.id);

            // Check all hazards belonging to this segment
            const hazards = st.entities.hazards;
            for (let i = 0; i < hazards.count; i++) {
              if (hazards.segmentIds[i] !== seg.id) continue;
              let bestDistSq = Infinity;
              let bestS = 0;
              const segPoly = seg as unknown as {
                polyCount: number;
                polyS: Float32Array;
                polyX: Float64Array;
                polyZ: Float64Array;
              };
              const hx = hazards.posX[i]!;
              const hz = hazards.posZ[i]!;
              for (let p = 0; p < segPoly.polyCount - 1; p++) {
                const ax = segPoly.polyX[p]!;
                const az = segPoly.polyZ[p]!;
                const bx = segPoly.polyX[p + 1]!;
                const bz = segPoly.polyZ[p + 1]!;
                const dx = bx - ax;
                const dz = bz - az;
                const lenSq = dx * dx + dz * dz;
                const t = lenSq > 1e-8 ? clamp(((hx - ax) * dx + (hz - az) * dz) / lenSq, 0, 1) : 0;
                const ex = hx - (ax + t * dx);
                const ez = hz - (az + t * dz);
                const dSq = ex * ex + ez * ez;
                if (dSq < bestDistSq) {
                  bestDistSq = dSq;
                  bestS = segPoly.polyS[p]! + t * (segPoly.polyS[p + 1]! - segPoly.polyS[p]!);
                }
              }
              sim.sampleSurface(hx, hz, seg.id, bestS, sampleScratch);
              // Fork runway (final 50m) must be obstacle-free
              if (sampleScratch.segmentId !== seg.id || sampleScratch.s >= seg.fork.obstacleFreeStartS) {
                throw new Error(
                  `Hazard violated 50m fork runway: seg=${seg.id}, sampleSeg=${sampleScratch.segmentId}, s=${sampleScratch.s}, limit=${seg.fork.obstacleFreeStartS}`,
                );
              }

              const defId = hazards.defIds[i];
              if (defId === 'boulder_large' || defId === 'pine_tree') {
                const safeX = seg.sampleSafeX(sampleScratch.s);
                const distFromSafe = Math.abs(sampleScratch.x - safeX);
                if (distFromSafe < 2.5) {
                  throw new Error(
                    `Lethal hazard '${defId}' inside safeX clearance: dist=${distFromSafe}m at seg=${seg.id} s=${sampleScratch.s}`,
                  );
                }
              }
            }

            // Check Delivery Zone cadence along segment path
            const zones = st.entities.deliveryZones;
            const zoneSList: number[] = [];
            for (let i = 0; i < zones.count; i++) {
              if (zones.segmentIds[i] !== seg.id) continue;
              let bestDistSq = Infinity;
              let bestS = 0;
              const segPoly = seg as unknown as {
                polyCount: number;
                polyS: Float32Array;
                polyX: Float64Array;
                polyZ: Float64Array;
              };
              const zx = zones.posX[i]!;
              const zz = zones.posZ[i]!;
              for (let p = 0; p < segPoly.polyCount - 1; p++) {
                const ax = segPoly.polyX[p]!;
                const az = segPoly.polyZ[p]!;
                const bx = segPoly.polyX[p + 1]!;
                const bz = segPoly.polyZ[p + 1]!;
                const dx = bx - ax;
                const dz = bz - az;
                const lenSq = dx * dx + dz * dz;
                const t = lenSq > 1e-8 ? clamp(((zx - ax) * dx + (zz - az) * dz) / lenSq, 0, 1) : 0;
                const ex = zx - (ax + t * dx);
                const ez = zz - (az + t * dz);
                const dSq = ex * ex + ez * ez;
                if (dSq < bestDistSq) {
                  bestDistSq = dSq;
                  bestS = segPoly.polyS[p]! + t * (segPoly.polyS[p + 1]! - segPoly.polyS[p]!);
                }
              }
              sim.sampleSurface(zx, zz, seg.id, bestS, sampleScratch);
              zoneSList.push(sampleScratch.s);
            }
            zoneSList.sort((a, b) => a - b);

            if (zoneSList.length > 0) {
              const prevS =
                seg.prevSegmentId !== null ? (segLastDeliveryS.get(seg.prevSegmentId) ?? null) : null;
              const prevLen =
                seg.prevSegmentId !== null ? (segLengthMap.get(seg.prevSegmentId) ?? 0) : 0;
              for (let z = 0; z < zoneSList.length; z++) {
                const curS = zoneSList[z]!;
                if (z === 0 && prevS !== null) {
                  deliveryCadences.push(prevLen - prevS + curS);
                } else if (z > 0) {
                  const gap = curS - zoneSList[z - 1]!;
                  deliveryCadences.push(gap);
                  intraSegmentCadences.push(gap);
                }
              }
              segLastDeliveryS.set(seg.id, zoneSList[zoneSList.length - 1]!);
            }

            // Verify solid building structures never intrude into safeX corridor
            const structures = st.entities.structures;
            for (let i = 0; i < structures.count; i++) {
              if (structures.segmentIds[i] !== seg.id) continue;
              checkedStructureCount++;
              const sx = structures.posX[i]!;
              const sz = structures.posZ[i]!;
              let bestDistSq = Infinity;
              let bestS = 0;
              const segPoly = seg as unknown as {
                polyCount: number;
                polyS: Float32Array;
                polyX: Float64Array;
                polyZ: Float64Array;
              };
              for (let p = 0; p < segPoly.polyCount - 1; p++) {
                const ax = segPoly.polyX[p]!;
                const az = segPoly.polyZ[p]!;
                const bx = segPoly.polyX[p + 1]!;
                const bz = segPoly.polyZ[p + 1]!;
                const dx = bx - ax;
                const dz = bz - az;
                const lenSq = dx * dx + dz * dz;
                const t = lenSq > 1e-8 ? clamp(((sx - ax) * dx + (sz - az) * dz) / lenSq, 0, 1) : 0;
                const ex = sx - (ax + t * dx);
                const ez = sz - (az + t * dz);
                const dSq = ex * ex + ez * ez;
                if (dSq < bestDistSq) {
                  bestDistSq = dSq;
                  bestS = segPoly.polyS[p]! + t * (segPoly.polyS[p + 1]! - segPoly.polyS[p]!);
                }
              }
              sim.sampleSurface(sx, sz, seg.id, bestS, sampleScratch);
              const safeX = seg.sampleSafeX(sampleScratch.s);
              seg.sampleSpineFrame(sampleScratch.s, frameScratch);
              const safeWx = frameScratch.posX + safeX * frameScratch.rightX;
              const safeWz = frameScratch.posZ + safeX * frameScratch.rightZ;

              const cosY = Math.cos(structures.yawRad[i]!);
              const sinY = Math.sin(structures.yawRad[i]!);
              const relX = safeWx - sx;
              const relZ = safeWz - sz;
              const localX = relX * cosY - relZ * sinY;
              const localZ = relX * sinY + relZ * cosY;
              const ax = Math.max(0, Math.abs(localX) - structures.halfWidth[i]!);
              const az = Math.max(0, Math.abs(localZ) - structures.halfDepth[i]!);
              const obbClearance = Math.hypot(ax, az);
              if (obbClearance < 1.5) {
                throw new Error(
                  `Structure '${structures.defIds[i]}' intruded into safeX corridor: clearance=${obbClearance.toFixed(2)}m at seg=${seg.id} s=${sampleScratch.s}`,
                );
              }
            }
          }
        }
      }

      // Smooth PD autopilot following safeX(s) and alternating left/right fork selection
      const activeSegId = st.surfaceSample.segmentId;
      const activeSeg =
        st.trailWindow.curr.id === activeSegId
          ? st.trailWindow.curr
          : st.trailWindow.nextLeft?.id === activeSegId
            ? st.trailWindow.nextLeft
            : st.trailWindow.nextRight?.id === activeSegId
              ? st.trailWindow.nextRight
              : st.trailWindow.curr;

      const lookAheadS = clamp(st.surfaceSample.s + 14, 0, activeSeg.length);
      let targetX = activeSeg.sampleSafeX(lookAheadS);

      if (
        activeSeg.id === st.trailWindow.curr.id &&
        activeSeg.fork.hasFork &&
        st.surfaceSample.s > activeSeg.length - 45
      ) {
        const chooseRight = forkCount % 2 === 1;
        targetX = chooseRight ? 9.0 : -9.0;
      }

      const downhillYaw = Math.atan2(-st.surfaceSample.tangentX, -st.surfaceSample.tangentZ);
      const latErr = targetX - st.surfaceSample.x;
      // Right offset (+latErr) requires clockwise (-yaw) relative to downhillYaw
      const desiredYaw = downhillYaw - clamp(latErr * 0.065, -0.55, 0.55);
      const headingErr = angleDelta(st.currSkier.headingRad, desiredYaw);
      // Negative headingErr means we must turn right (+steer)
      intent.steer = clamp(-headingErr * 2.2, -1, 1);

      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);

      const post = sim.getState();
      if (
        !Number.isFinite(post.currSkier.posX) ||
        !Number.isFinite(post.currSkier.posY) ||
        !Number.isFinite(post.currSkier.posZ) ||
        !Number.isFinite(post.currSkier.velX) ||
        !Number.isFinite(post.currSkier.velY) ||
        !Number.isFinite(post.currSkier.velZ) ||
        !Number.isFinite(post.currCamera.posY) ||
        !Number.isFinite(post.surfaceSample.groundY)
      ) {
        throw new Error(`Non-finite simulation value at tick ${tick}`);
      }

      const absVy = Math.abs(post.currSkier.velY);
      if (absVy > maxAbsVelY) maxAbsVelY = absVy;

      // Camera clearance invariants: never penetrate solid structure OBBs or clip overhead gates (outside airlift)
      const camX = post.currCamera.posX;
      const camY = post.currCamera.posY;
      const camZ = post.currCamera.posZ;
      const camStructs = post.entities.structures;
      for (let i = 0; i < camStructs.count; i++) {
        const dx = camX - camStructs.posX[i]!;
        const dz = camZ - camStructs.posZ[i]!;
        const maxR =
          camStructs.boundingRadius[i]! +
          CAMERA_STRUCTURE_CLEARANCE_SPECS.hardHorizMarginM * Math.SQRT2 +
          0.05;
        if (dx * dx + dz * dz >= maxR * maxR) continue;
        const yaw = camStructs.yawRad[i]!;
        const cosY = Math.cos(yaw);
        const sinY = Math.sin(yaw);
        const lx = dx * cosY - dz * sinY;
        const lz = dx * sinY + dz * cosY;
        const inXZ =
          Math.abs(lx) <
            camStructs.halfWidth[i]! + CAMERA_STRUCTURE_CLEARANCE_SPECS.hardHorizMarginM - 1e-2 &&
          Math.abs(lz) <
            camStructs.halfDepth[i]! + CAMERA_STRUCTURE_CLEARANCE_SPECS.hardHorizMarginM - 1e-2;
        const inY =
          camY >= camStructs.posY[i]! - camStructs.skirtDepth[i]! &&
          camY <
            camStructs.posY[i]! +
              camStructs.height[i]! +
              CAMERA_STRUCTURE_CLEARANCE_SPECS.hardTopMarginM -
              1e-2;
        if (inXZ && inY) {
          throw new Error(
            `Camera penetrated structure '${camStructs.defIds[i]}' at tick ${tick}`,
          );
        }
      }

      if (post.airlift.active) {
        ticksSinceAirlift = 0;
      } else {
        ticksSinceAirlift++;
      }

      if (ticksSinceAirlift > 90 && post.currSkier.grounded) {
        for (let slotIdx = 0; slotIdx < 5; slotIdx++) {
          const seg =
            slotIdx === 0
              ? post.trailWindow.prev
              : slotIdx === 1
                ? post.trailWindow.curr
                : slotIdx === 2
                  ? post.trailWindow.nextLeft
                  : slotIdx === 3
                    ? post.trailWindow.nextCenter
                    : post.trailWindow.nextRight;
          if (!seg) continue;
          const lms = seg.landmarks;
          for (let i = 0; i < lms.length; i++) {
            const lm = lms[i]!;
            const isOverhead =
              lm.kind === 'forkArch' ||
              (lm.overheadClearanceY !== undefined && Number.isFinite(lm.overheadClearanceY));
            if (!isOverhead) continue;
            const dx = camX - lm.worldX;
            const dz = camZ - lm.worldZ;
            const cosY = Math.cos(lm.yawRad);
            const sinY = Math.sin(lm.yawRad);
            const camFwd = -dx * sinY - dz * cosY;
            if (Math.abs(camFwd) >= 2.0) continue;
            const halfSpan =
              lm.gateHalfWidth !== undefined && Number.isFinite(lm.gateHalfWidth)
                ? computeGateHalfSpanM(lm.gateHalfWidth)
                : lm.kind === 'forkArch'
                  ? GATE_CLEARANCE_SPECS.defaultHalfSpanM
                  : Math.max(lm.clearanceRadius, 4.0);
            const camRight = dx * cosY - dz * sinY;
            if (Math.abs(camRight) >= halfSpan + 0.35) continue;
            const clearY =
              lm.overheadClearanceY !== undefined && Number.isFinite(lm.overheadClearanceY)
                ? lm.worldY + lm.overheadClearanceY
                : lm.worldY + computeGateCameraClearHeightM(halfSpan);
            const minCamGroundY =
              sim.sampleSurface(
                camX,
                camZ,
                post.surfaceSample.segmentId,
                post.surfaceSample.s,
                sampleScratch,
              ).groundY + 2.0;
            const minFrontFaceY =
              post.surfaceSample.valid && post.surfaceSample.normalY >= 0.2
                ? computeMinFrontFaceY(
                    post.currSkier.posY,
                    camX - post.currSkier.posX,
                    camZ - post.currSkier.posZ,
                    post.surfaceSample,
                  )
                : -Infinity;
            const hardFloorY = Math.max(minCamGroundY, minFrontFaceY);
            const allowedY = Math.max(clearY, hardFloorY);
            const signBottomY = clearY + GATE_CLEARANCE_SPECS.cameraClearanceMarginM;
            checkedGatePassCount++;
            if (camY > allowedY + 0.05 || (hardFloorY < signBottomY && camY >= signBottomY)) {
              throw new Error(
                `Camera exceeded overhead gate clearance at tick ${tick}: camY=${camY.toFixed(3)} clearY=${clearY.toFixed(3)} minCamGroundY=${minCamGroundY.toFixed(3)} minFrontFaceY=${minFrontFaceY.toFixed(3)} signBottomY=${signBottomY.toFixed(3)} ticksSinceAirlift=${ticksSinceAirlift} camFwd=${camFwd.toFixed(3)} camRight=${camRight.toFixed(3)} lm=${lm.id}`,
              );
            }
          }
        }
      }
      if (post.currSkier.velY > maxUpwardVelY) maxUpwardVelY = post.currSkier.velY;
      if (post.currSkier.speed > maxSpeed3d) maxSpeed3d = post.currSkier.speed;

      if (post.entities.hazards.count > maxActiveHazards) maxActiveHazards = post.entities.hazards.count;
      if (post.entities.presents.count > maxActivePresents) maxActivePresents = post.entities.presents.count;
      if (post.entities.deliveryZones.count > maxActiveZones) maxActiveZones = post.entities.deliveryZones.count;
      if (post.entities.creatures.count > maxActiveCreatures) maxActiveCreatures = post.entities.creatures.count;
      if (post.entities.structures.count > maxActiveStructures) {
        maxActiveStructures = post.entities.structures.count;
      }
      if (post.entities.slalomGates.count > maxActiveSlalomGates) {
        maxActiveSlalomGates = post.entities.slalomGates.count;
      }
      if (post.entities.ramps.count > maxActiveRamps) maxActiveRamps = post.entities.ramps.count;
      if (post.entities.decks.count > maxActiveDecks) maxActiveDecks = post.entities.decks.count;
      if (post.entities.tossedPresents.count > maxActiveTossed) {
        maxActiveTossed = post.entities.tossedPresents.count;
      }
      if (simInternals.sceneryStore.cachedCellCount > maxCachedSceneryCells) {
        maxCachedSceneryCells = simInternals.sceneryStore.cachedCellCount;
      }
      const shapeSize = simInternals.contactSolver.shapeCache?.size ?? 0;
      if (shapeSize > maxShapeCacheSize) maxShapeCacheSize = shapeSize;
      if (wasmAfterWarmup === null && runtime && post.distanceM >= 10_000) {
        wasmAfterWarmup = runtime.getFreeMemory();
      }
    }

    const finalState = sim.getState();
    expect(finalState.distanceM).toBeGreaterThanOrEqual(50000);
    expect(forkCount).toBeGreaterThanOrEqual(80);
    expect(finalState.rebase.rebaseCount).toBeGreaterThan(200);
    expect(seenSegmentIds.size).toBeGreaterThan(150);
    for (const stage of getAllStages()) {
      expect(seenStageIds.has(stage.id)).toBe(true);
    }

    // O(1) bounded active pool counts despite 50+ km traveled
    expect(maxActiveHazards).toBeLessThan(finalState.entities.hazards.capacity);
    expect(maxActivePresents).toBeLessThan(finalState.entities.presents.capacity);
    expect(maxActiveZones).toBeLessThan(finalState.entities.deliveryZones.capacity);
    expect(maxActiveCreatures).toBeLessThan(finalState.entities.creatures.capacity);
    expect(checkedStructureCount).toBeGreaterThan(10);
    expect(checkedGatePassCount).toBeGreaterThan(50);
    expect(maxActiveStructures).toBeLessThan(finalState.entities.structures.capacity);
    expect(maxActiveSlalomGates).toBeGreaterThan(0);
    expect(maxActiveSlalomGates).toBeLessThan(finalState.entities.slalomGates.capacity);
    expect(maxActiveRamps).toBeLessThan(finalState.entities.ramps.capacity);
    expect(maxActiveDecks).toBeLessThan(finalState.entities.decks.capacity);
    expect(maxActiveTossed).toBeLessThan(finalState.entities.tossedPresents.capacity);
    expect(maxCachedSceneryCells).toBeLessThanOrEqual(100);
    expect(maxShapeCacheSize).toBeLessThanOrEqual(128);
    expect(simInternals.pacingDirector.endDeliveryGapBySegment.size).toBeLessThanOrEqual(24);
    expect(simInternals.mountainField.clearanceCache.clearScaleCache.size).toBeLessThanOrEqual(80);
    expect(simInternals.trailWindow.goalExitGhostIds.size).toBeLessThanOrEqual(64);
    if (runtime && wasmAfterWarmup !== null) {
      expect(wasmAfterWarmup - runtime.getFreeMemory()).toBeLessThanOrEqual(64 * 1024);
    }

    // Verify Delivery Zone cadence across 50 km stays bounded under unified SegmentPacingPlan / Tier-1 cooldown ring.
    // Intra-segment spacing stays tightly bounded (<= 250 m). Cross-segment seams can exceed 250 m
    // when a short forking segment omits tailDeliveryS (leaving ~228-237 m) or when a crevasse
    // blocks the early delivery zone on the child segment (pushing first delivery to ~275 m).
    expect(deliveryCadences.length).toBeGreaterThan(150);
    expect(intraSegmentCadences.length).toBeGreaterThan(50);
    for (let i = 0; i < deliveryCadences.length; i++) {
      expect(deliveryCadences[i]!).toBeGreaterThanOrEqual(70);
      expect(deliveryCadences[i]!).toBeLessThanOrEqual(550);
    }
    for (let i = 0; i < intraSegmentCadences.length; i++) {
      expect(intraSegmentCadences[i]!).toBeLessThanOrEqual(250);
    }
    const sortedCadences = [...deliveryCadences].sort((a, b) => a - b);
    expect(sortedCadences[Math.floor(sortedCadences.length * 0.5)]!).toBeLessThanOrEqual(220);
    expect(sortedCadences[Math.floor(sortedCadences.length * 0.9)]!).toBeLessThanOrEqual(360);

    // Physics sanity guards: no fabricated vertical velY spikes (legacy bug hit +85 m/s) or speed blowups
    expect(maxAbsVelY).toBeLessThan(48);
    expect(maxUpwardVelY).toBeLessThan(20);
    expect(maxSpeed3d).toBeLessThan(56);

    sim.reset(99999);
    // sim.reset() clears shapeCache and immediately runs tick-0 syncWorld() for spawn-area bodies
    expect(simInternals.contactSolver.shapeCache?.size ?? 0).toBeLessThanOrEqual(16);
    sim.dispose();
  }, 45_000);
});
