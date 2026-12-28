import { describe, expect, it } from 'vitest';
import { getStageDef, STAGE_ORDER } from '../../content/stages';
import type { SideSpurTheme } from '../../content/types';
import { clamp, degToRad, wrapAngle } from '../../core/math';
import {
  createActiveTrackProjectionOut,
  createMountainSampleOut,
  createMutablePlayerIntent,
  createPisteHeightOut,
  createSpineFrameOut,
  createSpineProjectionOut,
  createSurfaceSample,
  createTerrainGridSampleOut,
  type SpineView,
} from '../contracts';
import { DebugDrawBuffer } from '../debugDrawBuffer';
import { MountainField } from '../mountainField';
import { SkiSimulation } from '../skiSimulation';
import {
  computeHalfpipeCadence,
  createConvergentSideSpurPolyline,
  createSpurPeelOffRangeOut,
  findSpurPeelOffRange,
  HALFPIPE_FLOOR_HALF_W_M,
  SIDE_SPUR_MAX_CURVATURE_RATIO,
  SIDE_SPUR_MAX_PITCH_RAD,
  SIDE_SPUR_MAX_SPAN_M,
  SIDE_SPUR_MAX_YAW_RAD,
  SIDE_SPUR_MIN_ISLAND_GAP_M,
  SIDE_SPUR_MIN_PITCH_RAD,
  SIDE_SPUR_MIN_SPAN_M,
  TrailSpine,
} from '../trailSpine';
import { SIDE_SPUR_ID_BASE, TrailWindow } from '../trailWindow';

function buildParentSpine(stageId: string, seed: number, length = 290): TrailSpine {
  const stage = getStageDef(stageId)!;
  return new TrailSpine({
    id: 1,
    stage,
    seed,
    length,
    startPosX: 0,
    startPosY: 0,
    startPosZ: 0,
    startYawRad: 0,
    startPitchRad: -degToRad(0.5 * (stage.terrain.pitchDeg[0] + stage.terrain.pitchDeg[1])),
    startHalfWidth: 0.5 * (stage.terrain.halfWidth[0] + stage.terrain.halfWidth[1]),
    hasFork: false,
    leftStageId: null,
    rightStageId: null,
    isForkChild: false,
    forkSide: 'none',
    seamWorldX: 0,
    seamWorldY: 0,
    seamWorldZ: 0,
    seamYawRad: 0,
    allowIslandDivider: false,
  });
}

describe('SideSpur convergent pocket branching (Phase E / WS4)', () => {
  it('achieves machine-precision C1 convergence in X/Y/Z/yaw/pitch at sStart and sEnd', () => {
    const parent = buildParentSpine('granite-gorge', 2048, 290);
    const sStart = 42;
    const sEnd = 217; // L_p = 175 m in [130, 180]
    const poly = createConvergentSideSpurPolyline({
      parent,
      parentStartS: sStart,
      parentEndS: sEnd,
      sideSign: 1,
      spurHalfWidth: 8.0,
      spurSkirtWidth: 6.0,
      initialPeakOffsetM: 28.0,
      spurTheme: 'powderGully',
    });
    expect(poly).not.toBeNull();

    const pStart = createSpineFrameOut();
    const pEnd = createSpineFrameOut();
    parent.sampleSpineFrame(sStart, pStart);
    parent.sampleSpineFrame(sEnd, pEnd);

    const spurSpine = new TrailSpine({
      id: SIDE_SPUR_ID_BASE,
      stage: parent.stage,
      seed: 999,
      length: poly!.length,
      startPosX: pStart.posX,
      startPosY: pStart.posY,
      startPosZ: pStart.posZ,
      startYawRad: pStart.yawRad,
      startPitchRad: pStart.pitchRad,
      startHalfWidth: poly!.lutHalfWidth[0]!,
      endHalfWidth: poly!.endHalfWidth,
      hasFork: false,
      leftStageId: null,
      rightStageId: null,
      isForkChild: false,
      forkSide: 'none',
      seamWorldX: pStart.posX,
      seamWorldY: pStart.posY,
      seamWorldZ: pStart.posZ,
      seamYawRad: pStart.yawRad,
      parentId: parent.id,
      customPolyline: poly!,
      isSideSpur: true,
      sideSpurSideSign: 1,
      spurTheme: 'powderGully',
      parentStartS: sStart,
      parentEndS: sEnd,
    });

    const s0 = createSpineFrameOut();
    const s1 = createSpineFrameOut();
    spurSpine.sampleSpineFrame(0, s0);
    spurSpine.sampleSpineFrame(spurSpine.length, s1);

    // Exact machine-precision C1 convergence at sStart
    expect(Math.abs(s0.posX - pStart.posX)).toBeLessThan(1e-12);
    expect(Math.abs(s0.posY - pStart.posY)).toBeLessThan(1e-12);
    expect(Math.abs(s0.posZ - pStart.posZ)).toBeLessThan(1e-12);
    expect(Math.abs(wrapAngle(s0.yawRad - pStart.yawRad))).toBeLessThan(1e-6);
    expect(Math.abs(s0.pitchRad - pStart.pitchRad)).toBeLessThan(1e-6);
    expect(Math.abs(s0.bankRad - pStart.bankRad)).toBeLessThan(1e-6);

    // Exact machine-precision C1 convergence at sEnd
    expect(Math.abs(s1.posX - pEnd.posX)).toBeLessThan(1e-12);
    expect(Math.abs(s1.posY - pEnd.posY)).toBeLessThan(1e-12);
    expect(Math.abs(s1.posZ - pEnd.posZ)).toBeLessThan(1e-12);
    expect(Math.abs(wrapAngle(s1.yawRad - pEnd.yawRad))).toBeLessThan(1e-6);
    expect(Math.abs(s1.pitchRad - pEnd.pitchRad)).toBeLessThan(1e-6);
    expect(Math.abs(s1.bankRad - pEnd.bankRad)).toBeLessThan(1e-6);

    // Valid empty macroNodes (NEVER undefined) & valid empty inner corridor facing parent (-1 for right spur)
    expect(spurSpine.isSideSpur).toBe(true);
    expect(spurSpine.macroNodes).toBeDefined();
    expect(spurSpine.macroNodes.count).toBe(0);
    expect(spurSpine.macroNodes.upExtCount).toBe(0);
    expect(spurSpine.macroNodes.downExtCount).toBe(0);
    expect(spurSpine.macroNodes.useUpstreamExt).toBe(false);
    expect(spurSpine.macroNodes.useDownstreamExt).toBe(false);
    expect(spurSpine.corridorLeft.count).toBe(0);
    expect(spurSpine.corridorLeft.boundsMinX).toBe(Infinity);
    expect(spurSpine.corridorLeft.boundsMaxX).toBe(-Infinity);
    expect(spurSpine.corridorRight.count).toBeGreaterThan(0);
  });

  it('enforces |k|*(hw+skirt) <= 0.395, |yaw| <= 60 deg, pitch in [-38, -5] deg, and pine-island gap across 200 seeds', () => {
    const frame = createSpineFrameOut();
    const midFrame = createSpineFrameOut();
    let acceptedCount = 0;

    for (let seed = 1; seed <= 200; seed++) {
      const stageId = STAGE_ORDER[seed % STAGE_ORDER.length]!;
      const parent = buildParentSpine(stageId, seed * 37 + 11, 520);
      const sStart = 50 + (seed % 30);
      const spanLp = 250 + (seed % 100); // [250, 349] in [240, 360]
      const sEnd = sStart + spanLp;

      // Always choose a non-chasm side
      const sideSign: -1 | 1 =
        parent.landscape.right.archetype === 'chasm'
          ? -1
          : parent.landscape.left.archetype === 'chasm'
            ? 1
            : seed % 2 === 0
              ? 1
              : -1;

      parent.sampleSpineFrame(0.5 * (sStart + sEnd), midFrame);
      const isPipe = seed % 2 === 0;
      const spurHw = isPipe ? 11.4 : 8.0;
      const spurSkirt = isPipe ? 4.2 : 6.0;
      const initialD = Math.min(52.0, Math.max(46.0, midFrame.halfWidth + spurHw + 20.0));

      const poly = createConvergentSideSpurPolyline({
        parent,
        parentStartS: sStart,
        parentEndS: sEnd,
        sideSign,
        spurHalfWidth: spurHw,
        spurSkirtWidth: spurSkirt,
        initialPeakOffsetM: initialD,
        spurTheme: isPipe ? 'treeHalfpipe' : 'powderGully',
      });
      if (!poly) continue;
      acceptedCount++;

      // Pine-island gap invariant
      expect(poly.peakOffsetM).toBeGreaterThanOrEqual(
        midFrame.halfWidth + spurHw + SIDE_SPUR_MIN_ISLAND_GAP_M - 1e-6,
      );

      for (let i = 0; i < poly.lutCount; i++) {
        const k = poly.lutCurvature[i]!;
        const hw = poly.lutHalfWidth[i]!;
        const yaw = poly.lutYaw[i]!;
        const pitch = poly.lutPitch[i]!;
        const ratio = Math.abs(k) * (hw + poly.skirtWidth);
        expect(ratio, `seed=${seed} stage=${stageId} i=${i}`).toBeLessThanOrEqual(
          SIDE_SPUR_MAX_CURVATURE_RATIO + 1e-6,
        );
        expect(ratio).toBeLessThanOrEqual(0.395);
        expect(Math.abs(yaw), `seed=${seed} i=${i}`).toBeLessThanOrEqual(
          SIDE_SPUR_MAX_YAW_RAD + 1e-5,
        );
        expect(Math.abs(yaw)).toBeLessThanOrEqual(degToRad(60));
        expect(pitch, `seed=${seed} i=${i}`).toBeGreaterThanOrEqual(SIDE_SPUR_MIN_PITCH_RAD - 1e-5);
        expect(pitch, `seed=${seed} i=${i}`).toBeLessThanOrEqual(SIDE_SPUR_MAX_PITCH_RAD + 1e-5);
      }

      // Check sampleSpineFrame agrees at midpoint
      parent.sampleSpineFrame(sStart, frame);
      expect(Math.hypot(poly.lutPosX[0]! - frame.posX, poly.lutPosZ[0]! - frame.posZ)).toBeLessThan(
        1e-9,
      );
    }

    // Majority of 200 seeds across all 5 stages produce valid spurs (only steep icy-black/blizzard-ridge pitch dips abort)
    expect(acceptedCount).toBeGreaterThanOrEqual(150);

    // Abort cleanly when initialPeakOffsetM violates pine-island gap
    const wideParent = buildParentSpine('powder-bowl', 77, 290);
    const impossible = createConvergentSideSpurPolyline({
      parent: wideParent,
      parentStartS: 40,
      parentEndS: 195,
      sideSign: 1,
      spurHalfWidth: 9.5,
      spurSkirtWidth: 5.5,
      initialPeakOffsetM: 22.0, // strictly below hw_parent + 9.5 + 6
    });
    expect(impossible).toBeNull();
  });

  it('produces zero height crease across overlap cores on a strongly banked curved parent', () => {
    // Build a strongly curved, strongly banked parent spine (granite-gorge banked turn)
    const stage = getStageDef('granite-gorge')!;
    const bankedParent = new TrailSpine({
      id: 1,
      stage,
      seed: 2048,
      length: 290,
      startPosX: 0,
      startPosY: 0,
      startPosZ: 0,
      startYawRad: 0,
      startPitchRad: -degToRad(18),
      startHalfWidth: 12.5,
      hasFork: false,
      leftStageId: null,
      rightStageId: null,
      isForkChild: false,
      forkSide: 'none',
      seamWorldX: 0,
      seamWorldY: 0,
      seamWorldZ: 0,
      seamYawRad: 0,
      allowIslandDivider: false,
    });

    const sStart = 40;
    const sEnd = 216;
    const poly = createConvergentSideSpurPolyline({
      parent: bankedParent,
      parentStartS: sStart,
      parentEndS: sEnd,
      sideSign: 1,
      spurHalfWidth: 8.0,
      spurSkirtWidth: 6.0,
      initialPeakOffsetM: 30.0,
      spurTheme: 'powderGully',
    });
    expect(poly).not.toBeNull();

    const fStart = createSpineFrameOut();
    bankedParent.sampleSpineFrame(sStart, fStart);
    const spurSpine = new TrailSpine({
      id: SIDE_SPUR_ID_BASE,
      stage,
      seed: 1234,
      length: poly!.length,
      startPosX: fStart.posX,
      startPosY: fStart.posY,
      startPosZ: fStart.posZ,
      startYawRad: fStart.yawRad,
      startPitchRad: fStart.pitchRad,
      startHalfWidth: poly!.lutHalfWidth[0]!,
      endHalfWidth: poly!.endHalfWidth,
      hasFork: false,
      leftStageId: null,
      rightStageId: null,
      isForkChild: false,
      forkSide: 'none',
      seamWorldX: fStart.posX,
      seamWorldY: fStart.posY,
      seamWorldZ: fStart.posZ,
      seamYawRad: fStart.yawRad,
      parentId: bankedParent.id,
      customPolyline: poly!,
      isSideSpur: true,
      sideSpurSideSign: 1,
      spurTheme: 'powderGully',
      parentStartS: sStart,
      parentEndS: sEnd,
    });

    // Confirm parent actually has non-trivial banking across the overlap span
    const pf = createSpineFrameOut();
    let maxParentAbsBank = 0;
    for (let s = sStart; s <= sStart + 30; s += 2) {
      bankedParent.sampleSpineFrame(s, pf);
      if (Math.abs(pf.bankRad) > maxParentAbsBank) maxParentAbsBank = Math.abs(pf.bankRad);
    }
    expect(maxParentAbsBank).toBeGreaterThan(0.02);

    // Compare parent vs spur heights across BOTH entry and exit overlap cores (|d| <= hw_parent + 2)
    const sFrame = createSpineFrameOut();
    const pProj = createSpineProjectionOut();
    const pHeight = createPisteHeightOut();
    const sHeight = createPisteHeightOut();
    const overlapInfo = { parentS: 0, parentD: 0, parentHw: 0, spurHw: 0 };

    let maxOverlapDiffM = 0;
    let checkedPoints = 0;
    for (let s = 0; s <= spurSpine.length; s += 2) {
      spurSpine.sampleOverlapInfo(s, overlapInfo);
      if (Math.abs(overlapInfo.parentD) > overlapInfo.parentHw + 2.0) continue;
      // Confirm reliefRamp is identically 0 across overlap cores
      expect(spurSpine.sampleSpurReliefRamp(s)).toBe(0);

      spurSpine.sampleSpineFrame(s, sFrame);
      for (let x = -4; x <= 4; x += 2) {
        const wx = sFrame.posX + x * Math.cos(sFrame.yawRad);
        const wz = sFrame.posZ - x * Math.sin(sFrame.yawRad);
        bankedParent.projectXZ(wx, wz, pProj);
        if (Math.abs(pProj.signedX) > pProj.halfWidth) continue;
        bankedParent.evaluatePisteHeight(pProj.s, pProj.signedX, pHeight);
        spurSpine.evaluatePisteHeight(s, x, sHeight);
        const diff = Math.abs(pHeight.heightY - sHeight.heightY);
        if (diff > maxOverlapDiffM) maxOverlapDiffM = diff;
        checkedPoints++;
      }
    }
    expect(checkedPoints).toBeGreaterThan(40);
    expect(maxOverlapDiffM).toBeLessThan(0.18);

    // Verify smooth MountainField evaluation (no sudden crease/step across fullHSum/fullCount transition)
    const spines: SpineView[] = [bankedParent, spurSpine];
    const field = new MountainField({
      elevationSpines: spines,
      collectSpinesInBounds(_minX, _maxX, _minZ, _maxZ, _pad, out) {
        out.length = 0;
        out.push(bankedParent, spurSpine);
      },
    });
    const sample = createMountainSampleOut();
    let maxStepSlope = 0;
    for (const sProbe of [0, 6, 12, 18, 24, spurSpine.length - 24, spurSpine.length - 12, spurSpine.length]) {
      spurSpine.sampleSpineFrame(sProbe, sFrame);
      const r0X = Math.cos(sFrame.yawRad);
      const r0Z = -Math.sin(sFrame.yawRad);
      let prevH = NaN;
      for (let lat = -10; lat <= 10; lat += 0.5) {
        const wx = sFrame.posX + lat * r0X;
        const wz = sFrame.posZ + lat * r0Z;
        field.evaluate(wx, wz, sample);
        if (Number.isFinite(prevH)) {
          const stepSlope = Math.abs(sample.heightY - prevH) / 0.5;
          if (stepSlope > maxStepSlope) maxStepSlope = stepSlope;
        }
        prevH = sample.heightY;
      }
    }
    // No abrupt vertical cliff or crease across overlap cross-sections
    expect(maxStepSlope).toBeLessThan(0.55);
  });

  it('keeps TerrainMacroCache valid and prevents ghost-spine pruning from corrupting prev.useDownstreamExt', () => {
    const win = new TrailWindow(1042, 'sunny-blue', undefined, undefined, false);
    const field = new MountainField(win);
    win.reset(1042, 'sunny-blue', {
      forkMode: 'lock',
      terrainExperiment: { kind: 'sideSpur', spurTheme: 'powderGully', sideSign: 1 },
    });

    expect(win.curr.sideSpurs.length).toBe(1);
    const rootSpur = win.curr.sideSpurs[0]!;
    expect(rootSpur.id).toBeGreaterThanOrEqual(SIDE_SPUR_ID_BASE);
    expect(rootSpur.spine.isSideSpur).toBe(true);
    expect(rootSpur.spine.macroNodes.count).toBe(0);
    expect(rootSpur.spine.macroNodes.useDownstreamExt).toBe(false);

    // Evaluate a 1D strip so TerrainMacroCache builds and validates against all elevationSpines
    const grid = createTerrainGridSampleOut(64, 1);
    field.sampleColumnGrid(-32, -80, 64, 1, 1.0, 0, grid, true);
    const macroCache = (field as unknown as { macroCache: { valid: boolean } }).macroCache;
    expect(macroCache.valid).toBe(true);

    // Advance several segments so old parents + side spurs enter _ghostSpines and eventually prune
    const frame = createSpineFrameOut();
    for (let step = 0; step < 6; step++) {
      const next = win.nextLeft!;
      const advS = Math.min(next.length - 10, 65);
      next.sampleSpineFrame(advS, frame);
      win.updateProgression(next.id, advS, 40, frame.posX, frame.posZ);

      // prev must NEVER have its useDownstreamExt re-enabled while curr is attached downstream!
      expect(win.prev).not.toBeNull();
      expect(win.prev!.spine.macroNodes.useDownstreamExt).toBe(false);

      // No SideSpur ghost may ever have useDownstreamExt === true
      for (const g of win.ghostSpines) {
        if (g.isSideSpur) {
          expect(g.macroNodes.useDownstreamExt).toBe(false);
          expect(g.macroNodes.count).toBe(0);
        }
      }
    }

    // Force-prune a SideSpur ghost far away while keeping its parent ghost nearby, and verify
    // the parent ghost (which still has a downstream child) does NOT get useDownstreamExt corrupted!
    const internalWin = win as unknown as {
      _ghostSpines: TrailSpine[];
      pruneGhostSpines: (x: number, z: number) => void;
    };
    const spurGhost = internalWin._ghostSpines.find((g) => g.isSideSpur);
    expect(spurGhost).toBeDefined();
    const parentOfSpur =
      internalWin._ghostSpines.find((g) => g.id === spurGhost!.parentId) ??
      (win.prev?.id === spurGhost!.parentId ? win.prev.spine : undefined);
    expect(parentOfSpur).toBeDefined();
    expect(parentOfSpur!.macroNodes.useDownstreamExt).toBe(false);

    // Shift ONLY the spur ghost far away so pruneGhostSpines prunes it while keeping its parent alive
    spurGhost!.rebaseOrigin(5000, 0, 5000);
    win.curr.sampleSpineFrame(10, frame);
    internalWin.pruneGhostSpines(frame.posX, frame.posZ);

    expect(internalWin._ghostSpines.includes(spurGhost!)).toBe(false);
    expect(parentOfSpur!.macroNodes.useDownstreamExt).toBe(false);

    // Macro cache remains valid after pruning
    field.sampleColumnGrid(-32, Math.round(frame.posZ), 64, 1, 1.0, 0, grid, true);
    expect(macroCache.valid).toBe(true);
  });

  it('tracks entry, full loop, and rejoin via ActiveTrackProjector without corrupting updateProgression or shifting existing seeds', () => {
    // 1. Bit-exact determinism check: isolated manual attachSideSpur does not mutate segment seeds/IDs
    const plainStageResolver = (id: string) => {
      const def = getStageDef(id);
      return def ? { ...def, terrainFeatures: undefined } : undefined;
    };
    const winA = new TrailWindow(1042, 'sunny-blue', undefined, plainStageResolver, false);
    const winB = new TrailWindow(1042, 'sunny-blue', undefined, plainStageResolver, false);
    expect(winA.curr.id).toBe(1);
    expect(winA.curr.seed).toBe(winB.curr.seed);
    expect(winA.curr.sideSpurs.length).toBe(0);
    expect(winA.nextLeft?.id).toBe(winB.nextLeft?.id);
    expect(winA.nextRight?.id).toBe(winB.nextRight?.id);

    // Segments with an overlapping IslandDivider cleanly reject SideSpur attachment without mutating state
    const dividerFallbackResolver = (id: string) => {
      const def = getStageDef(id);
      return def
        ? {
            ...def,
            terrainFeatures: undefined,
            layout: { ...def.layout, islandDividerChance: 0.2 },
          }
        : undefined;
    };
    const winDiv = new TrailWindow(4242, 'sunny-blue', undefined, dividerFallbackResolver, false);
    expect(winDiv.curr.divider).not.toBeNull();
    expect(winDiv.attachSideSpur(winDiv.curr, { spurTheme: 'powderGully', sideSign: 1 })).toBeNull();

    // Attaching a SideSpur manually must NOT touch nextSegmentId or change future main segment seeds/IDs!
    const attached = winA.attachSideSpur(winA.curr, { spurTheme: 'powderGully', sideSign: 1 });
    expect(attached).not.toBeNull();
    expect(attached!.id).toBe(SIDE_SPUR_ID_BASE);
    expect(attached!.treeDepth).toBe(winA.curr.treeDepth);

    const frameA = createSpineFrameOut();
    const frameB = createSpineFrameOut();
    winA.nextLeft!.sampleSpineFrame(60, frameA);
    winB.nextLeft!.sampleSpineFrame(60, frameB);
    const advA = winA.updateProgression(winA.nextLeft!.id, 60, 40, frameA.posX, frameA.posZ);
    const advB = winB.updateProgression(winB.nextLeft!.id, 60, 40, frameB.posX, frameB.posZ);
    expect(winA.curr.id).toBe(winB.curr.id);
    expect(winA.curr.seed).toBe(winB.curr.seed);
    expect(winA.nextLeft?.id).toBe(winB.nextLeft?.id);
    expect(winA.nextLeft?.seed).toBe(winB.nextLeft?.seed);
    expect(advA.spawnedSegments.length).toBe(advB.spawnedSegments.length);

    // 2. Full enter -> traverse -> rejoin ActiveTrackProjector lifecycle + updateProgression early return
    const win = new TrailWindow(1042, 'sunny-blue');
    win.reset(1042, 'sunny-blue', {
      forkMode: 'lock',
      terrainExperiment: { kind: 'sideSpur', spurTheme: 'powderGully', sideSign: 1 },
    });
    const parent = win.curr;
    const spur = parent.sideSpurs[0]!;
    const projOut = createActiveTrackProjectionOut();
    const sFrame = createSpineFrameOut();

    // Start on parent upstream of split
    let hintId = parent.id;
    let hintS = spur.parentStartS - 10;
    parent.sampleSpineFrame(hintS, sFrame);
    win.projectActiveWindow(sFrame.posX, sFrame.posZ, hintId, hintS, projOut);
    expect(projOut.segmentId).toBe(parent.id);

    // At exact split mouth (spurS <= 8 m), stays cleanly on parent
    spur.sampleSpineFrame(4, sFrame);
    win.projectActiveWindow(sFrame.posX, sFrame.posZ, projOut.segmentId, projOut.s, projOut);
    expect(projOut.segmentId).toBe(parent.id);

    // Walk along the entire spur loop and confirm switch into spur, zero false progression, and clean rejoin!
    let enteredSpur = false;
    let spurTicks = 0;
    let rejoinedParent = false;
    for (let s = 10; s <= spur.length; s += 4) {
      spur.sampleSpineFrame(Math.min(s, spur.length), sFrame);
      win.projectActiveWindow(sFrame.posX, sFrame.posZ, hintId, hintS, projOut);
      hintId = projOut.segmentId;
      hintS = projOut.s;

      if (projOut.segmentId === spur.id) {
        enteredSpur = true;
        spurTicks++;
        // Calling updateProgression while on a SideSpur MUST return early with zero promotion/pruning
        const adv = win.updateProgression(spur.id, projOut.s, 40, sFrame.posX, sFrame.posZ);
        expect(adv.prunedIds.length).toBe(0);
        expect(adv.spawnedSegments.length).toBe(0);
        expect(adv.forkEntered).toBeNull();
        expect(win.curr.id).toBe(parent.id);
      } else if (enteredSpur && s >= spur.length - 8) {
        expect(projOut.segmentId).toBe(parent.id);
        rejoinedParent = true;
      }
    }
    expect(enteredSpur).toBe(true);
    expect(spurTicks).toBeGreaterThan(20);
    expect(rejoinedParent).toBe(true);

    // Cold findBestAcrossWindow (hintSegmentId = -1) at spur midpoint resolves directly to spur
    spur.sampleSpineFrame(spur.length * 0.5, sFrame);
    win.projectActiveWindow(sFrame.posX, sFrame.posZ, -1, 0, projOut);
    expect(projOut.segmentId).toBe(spur.id);
    expect(Math.abs(projOut.s - spur.length * 0.5)).toBeLessThan(1.5);
  });

  it('prunes spur pools in lockstep, enforces S6 onSegmentCreated ordering, and stays invariant across 128 m rebases', () => {
    // 1. S6 ordering: onSegmentCreated(spur) fires ONLY AFTER elevationSpines already contains spur
    let sawSpurCreated = false;
    let winCheck: TrailWindow | null = null;
    winCheck = new TrailWindow(1042, 'sunny-blue', (seg) => {
      if (seg.isSideSpur && winCheck !== null) {
        sawSpurCreated = true;
        expect(winCheck.elevationSpines.some((sp) => sp.id === seg.id)).toBe(true);
      }
    });
    winCheck.reset(1042, 'sunny-blue', {
      forkMode: 'lock',
      terrainExperiment: { kind: 'sideSpur', spurTheme: 'powderGully', sideSign: 1 },
    });
    expect(sawSpurCreated).toBe(true);

    // 2. Full SkiSimulation lockstep pool pruning & 128 m rebase invariance
    const sim = new SkiSimulation({
      seed: 1042,
      startStageId: 'sunny-blue',
      gameMode: 'endless',
      forkMode: 'normal',
      progressiveDifficulty: false,
    });
    sim.reset(1042, 'skier_fox', {
      gameMode: 'endless',
      startStageId: 'sunny-blue',
      forkMode: 'normal',
      progressiveDifficulty: false,
      terrainExperiment: { kind: 'sideSpur', spurTheme: 'powderGully', sideSign: 1 },
    });

    const tw = (sim as unknown as { trailWindow: TrailWindow }).trailWindow;
    const currSpur = tw.curr.sideSpurs[0]!;
    expect(currSpur).toBeDefined();
    expect(currSpur.spurTheme).toBe('powderGully');

    // Confirm spur entities (presents, slalom pennants, pine island hazards) were baked under currSpur.id
    const st0 = sim.getState();
    const countForSeg = (ids: { readonly length: number; readonly [i: number]: number }, count: number, segId: number): number => {
      let n = 0;
      for (let i = 0; i < count; i++) {
        if (ids[i] === segId) n++;
      }
      return n;
    };
    expect(countForSeg(st0.entities.presents.segmentIds, st0.entities.presents.count, currSpur.id)).toBeGreaterThanOrEqual(5);
    expect(countForSeg(st0.entities.slalomGates.segmentIds, st0.entities.slalomGates.count, currSpur.id)).toBeGreaterThanOrEqual(2);
    expect(countForSeg(st0.entities.hazards.segmentIds, st0.entities.hazards.count, currSpur.id)).toBeGreaterThanOrEqual(3);
    expect(currSpur.landmarks.some((lm) => lm.id === `spur_beacon_${currSpur.id}`)).toBe(true);

    // Check TerrainWindowView exposes sideSpurs and their landmarks cleanly across the sim/render contract seam
    expect(st0.trailWindow.curr.sideSpurs?.some((sp) => sp.id === currSpur.id)).toBe(true);
    expect(
      st0.trailWindow.curr.sideSpurs?.some((sp) =>
        sp.landmarks.some((lm) => lm.id === `spur_beacon_${currSpur.id}`),
      ),
    ).toBe(true);

    // Check DebugDrawBuffer includes spur safeX points
    const dbg = new DebugDrawBuffer();
    dbg.enabled = true;
    dbg.update(
      tw,
      (sim as unknown as { pools: Parameters<DebugDrawBuffer['update']>[1] }).pools,
      st0.currSkier,
      st0.surfaceSample,
    );
    let spurDebugPts = 0;
    for (let i = 0; i < dbg.safePathPointCount; i++) {
      if (dbg.safePathSegmentIds[i] === currSpur.id) spurDebugPts++;
    }
    expect(spurDebugPts).toBeGreaterThan(5);

    // 128 m Rebase invariance: single exact shift of spur coordinates, landmarks, and terrain height!
    const preFrame = createSpineFrameOut();
    currSpur.sampleSpineFrame(currSpur.length * 0.5, preFrame);
    const preHeight = st0.mountainField.evaluateHeight(preFrame.posX, preFrame.posZ);
    const preLmX = currSpur.landmarks[0]!.worldX;
    const preLmY = currSpur.landmarks[0]!.worldY;
    const preLmZ = currSpur.landmarks[0]!.worldZ;

    (sim as unknown as { performOriginRebase: (dx: number, dy: number, dz: number) => void }).performOriginRebase(
      128,
      -64,
      -128,
    );

    const postFrame = createSpineFrameOut();
    currSpur.sampleSpineFrame(currSpur.length * 0.5, postFrame);
    expect(postFrame.posX).toBeCloseTo(preFrame.posX - 128, 6);
    expect(postFrame.posY).toBeCloseTo(preFrame.posY + 64, 6);
    expect(postFrame.posZ).toBeCloseTo(preFrame.posZ + 128, 6);
    expect(currSpur.landmarks[0]!.worldX).toBeCloseTo(preLmX - 128, 6);
    expect(currSpur.landmarks[0]!.worldY).toBeCloseTo(preLmY + 64, 6);
    expect(currSpur.landmarks[0]!.worldZ).toBeCloseTo(preLmZ + 128, 6);
    const postHeight = st0.mountainField.evaluateHeight(postFrame.posX, postFrame.posZ);
    expect(postHeight).toBeCloseTo(preHeight + 64, 4);

    // Lockstep pruning: advance twice so curr (and currSpur) is promoted to prev and then pruned!
    // Also check unchosen fork branch's spur is pruned on first advance!
    const unchosenSpurId = tw.nextRight?.sideSpurs[0]?.id ?? -1;
    const pruneAndSync = (sim as unknown as { pruneAndSyncPools: (ids: readonly number[]) => void });
    const f = createSpineFrameOut();
    const firstNext = tw.nextLeft!;
    firstNext.sampleSpineFrame(60, f);
    const adv1 = tw.updateProgression(firstNext.id, 60, 40, f.posX, f.posZ);
    if (unchosenSpurId >= 0) {
      expect(adv1.prunedIds).toContain(unchosenSpurId);
      expect(tw.ghostSpines.some((g) => g.id === unchosenSpurId)).toBe(true);
    }
    pruneAndSync.pruneAndSyncPools(adv1.prunedIds);

    const secondNext = tw.nextLeft!;
    secondNext.sampleSpineFrame(60, f);
    const adv2 = tw.updateProgression(secondNext.id, 60, 40, f.posX, f.posZ);
    expect(adv2.prunedIds).toContain(currSpur.id);
    expect(tw.ghostSpines.some((g) => g.id === currSpur.id)).toBe(true);
    pruneAndSync.pruneAndSyncPools(adv2.prunedIds);

    const stAfter = sim.getState();
    expect(countForSeg(stAfter.entities.presents.segmentIds, stAfter.entities.presents.count, currSpur.id)).toBe(0);
    expect(countForSeg(stAfter.entities.slalomGates.segmentIds, stAfter.entities.slalomGates.count, currSpur.id)).toBe(0);
    expect(countForSeg(stAfter.entities.hazards.segmentIds, stAfter.entities.hazards.count, currSpur.id)).toBe(0);
    if (unchosenSpurId >= 0) {
      expect(countForSeg(stAfter.entities.presents.segmentIds, stAfter.entities.presents.count, unchosenSpurId)).toBe(0);
    }

    sim.dispose();
  });

  it('resolves AirliftController.findSafeAirliftTarget safely on a SideSpur (mid-spur and exit-handback)', () => {
    const sim = new SkiSimulation({
      seed: 1042,
      startStageId: 'sunny-blue',
      gameMode: 'endless',
      forkMode: 'lock',
      progressiveDifficulty: false,
    });
    sim.reset(1042, 'skier_fox', {
      gameMode: 'endless',
      startStageId: 'sunny-blue',
      forkMode: 'lock',
      progressiveDifficulty: false,
      terrainExperiment: { kind: 'sideSpur', spurTheme: 'powderGully', sideSign: 1 },
    });

    const tw = (sim as unknown as { trailWindow: TrailWindow }).trailWindow;
    const spur = tw.curr.sideSpurs[0]!;
    const airlift = (sim as unknown as {
      airliftController: {
        findSafeAirliftTarget: (
          surface: ReturnType<typeof createSurfaceSample>,
          out: { x: number; y: number; z: number; segmentId: number; s: number },
        ) => void;
      };
    }).airliftController;

    // 1. Mid-spur wipeout -> drops cleanly onto the SPUR (not parent at spurS!)
    const midS = spur.length * 0.5;
    const surf = createSurfaceSample();
    surf.segmentId = spur.id;
    surf.s = midS;
    surf.valid = true;

    const target = { x: 0, y: 0, z: 0, segmentId: -1, s: 0 };
    airlift.findSafeAirliftTarget(surf, target);

    expect(target.segmentId).toBe(spur.id);
    expect(target.s).toBeCloseTo(midS + 6, 4);

    const spurFrame = createSpineFrameOut();
    spur.sampleSpineFrame(target.s, spurFrame);
    const parentFrame = createSpineFrameOut();
    tw.curr.sampleSpineFrame(target.s, parentFrame);

    const distToSpur = Math.hypot(target.x - spurFrame.posX, target.z - spurFrame.posZ);
    const distToParentAtSpurS = Math.hypot(target.x - parentFrame.posX, target.z - parentFrame.posZ);
    expect(distToSpur).toBeLessThan(spurFrame.halfWidth);
    expect(distToParentAtSpurS).toBeGreaterThan(15);

    // 2. Near-exit wipeout (spurS + 6 >= spur.length - 8) -> hands cleanly back onto parent past parentEndS
    surf.segmentId = spur.id;
    surf.s = spur.length - 10;
    airlift.findSafeAirliftTarget(surf, target);
    expect(target.segmentId).toBe(tw.curr.id);
    expect(target.s).toBeCloseTo(spur.parentEndS + 4, 4);

    sim.dispose();
  });

  it('bakes both signature spur themes cleanly with pine-tree islands strictly outside spur corridors and supports QA seek', () => {
    const themes: readonly SideSpurTheme[] = ['treeHalfpipe', 'powderGully'];

    for (const theme of themes) {
      const sim = new SkiSimulation({
        seed: 2048,
        startStageId: 'granite-gorge',
        gameMode: 'endless',
        forkMode: 'lock',
        progressiveDifficulty: false,
      });
      sim.reset(2048, 'skier_fox', {
        gameMode: 'endless',
        startStageId: 'granite-gorge',
        forkMode: 'lock',
        progressiveDifficulty: false,
        terrainExperiment: {
          kind: 'sideSpur',
          spurTheme: theme,
          sideSign: 1,
          startInsideSpur: theme === 'treeHalfpipe',
        },
      });

      const tw = (sim as unknown as { trailWindow: TrailWindow }).trailWindow;
      const spur = tw.curr.sideSpurs[0]!;
      expect(spur, `theme=${theme}`).toBeDefined();
      expect(spur.spurTheme).toBe(theme);

      const st = sim.getState();
      const proj = createSpineProjectionOut();
      const parentProj = createSpineProjectionOut();

      // Verify zero pine_tree hazards sit inside EITHER the spur or parent playable corridor
      let pineIslandCount = 0;
      let boulderCount = 0;
      for (let i = 0; i < st.entities.hazards.count; i++) {
        if (st.entities.hazards.segmentIds[i] !== spur.id) continue;
        const defId = st.entities.hazards.defIds[i]!;
        const hx = st.entities.hazards.posX[i]!;
        const hz = st.entities.hazards.posZ[i]!;
        spur.projectXZ(hx, hz, proj);
        if (defId === 'pine_tree') {
          expect(Math.abs(proj.signedX), `${theme} pine must stay outside spur corridor`).toBeGreaterThan(
            proj.halfWidth + 1.5,
          );
          tw.curr.projectXZ(hx, hz, parentProj);
          expect(
            Math.abs(parentProj.signedX),
            `${theme} pine must stay outside parent corridor`,
          ).toBeGreaterThan(parentProj.halfWidth + 1.5);
          pineIslandCount++;
        } else if (defId === 'boulder_small' || defId === 'boulder_large') {
          expect(defId).not.toBe('boulder_large');
          boulderCount++;
        }
      }
      expect(pineIslandCount, `${theme} pine island trees`).toBeGreaterThanOrEqual(3);

      if (theme === 'powderGully') {
        expect(boulderCount).toBe(0);
        // Deep powder bowl surface inside gully
        expect(spur.evaluatePisteSurface(spur.length * 0.5, 0)).toBe('powder');
        // Widely-spaced red scoring slalom gates (2-3) + zero blue markerStyle === 1 flags
        let scoringGates = 0;
        let blueMarkers = 0;
        for (let i = 0; i < st.entities.slalomGates.count; i++) {
          if (st.entities.slalomGates.segmentIds[i] !== spur.id) continue;
          if (st.entities.slalomGates.markerStyle[i] === 0) scoringGates++;
          else if (st.entities.slalomGates.markerStyle[i] === 1) blueMarkers++;
        }
        expect(scoringGates).toBeGreaterThanOrEqual(2);
        expect(scoringGates).toBeLessThanOrEqual(3);
        expect(blueMarkers).toBe(0);
      } else if (theme === 'treeHalfpipe') {
        expect(boulderCount).toBe(0);
        expect(spur.spine.pisteFeatureKind).toBe('halfpipe');
        // Zero ice anywhere on treeHalfpipe spur
        for (let s = 0; s <= spur.length; s += 8) {
          expect(spur.evaluatePisteSurface(s, 0)).not.toBe('ice');
          expect(spur.evaluatePisteSurface(s, 5)).not.toBe('ice');
        }
        // Zero blue coping pennants + alternate-arc red tilted wall gates
        const cadence = computeHalfpipeCadence(
          spur.spine.featureStartS,
          spur.spine.featureEndS,
          spur.spine.getHalfpipeEnvelopeRampM(),
          true,
        );
        let blueMarkers = 0;
        let tiltedWallGates = 0;
        for (let i = 0; i < st.entities.slalomGates.count; i++) {
          if (st.entities.slalomGates.segmentIds[i] !== spur.id) continue;
          if (st.entities.slalomGates.markerStyle[i] === 1) blueMarkers++;
          else if (st.entities.slalomGates.markerStyle[i] === 0) tiltedWallGates++;
        }
        expect(blueMarkers).toBe(0);
        expect(tiltedWallGates).toBe(Math.ceil(cadence.stationCount / 2));
        expect(tiltedWallGates).toBeGreaterThanOrEqual(2);
      }

      // QA seek works for both 'terrain-feature' and 'sideSpur'
      expect(sim.seekFeatureForQA('terrain-feature')).toBe(true);
      if (theme === 'treeHalfpipe') {
        expect(sim.getState().surfaceSample.segmentId).toBe(spur.id);
        // Step 36 ticks carving inside the treeHalfpipe spur cleanly without wipeout
        const intent = createMutablePlayerIntent();
        intent.pushOff = true;
        sim.step(1 / 60, intent);
        intent.pushOff = false;
        intent.steer = 0.28;
        for (let tick = 0; tick < 36; tick++) {
          sim.step(1 / 60, intent);
          expect(sim.getState().skierState).toBe('skiing');
        }
      } else {
        expect(sim.seekFeatureForQA('sideSpur')).toBe(true);
        expect(sim.getState().surfaceSample.segmentId).toBe(spur.id);
      }

      sim.dispose();
    }
  });

  it('builds 240-360 m S-curved SideSpurs with widened 21.6 m treeHalfpipe bowls, trailhead arrow landmarks, phase-locked gift arcs, and floor-clamped bears', () => {
    const sim = new SkiSimulation({
      seed: 3141,
      startStageId: 'sunny-blue',
      gameMode: 'endless',
      forkMode: 'lock',
      progressiveDifficulty: false,
    });
    sim.reset(3141, 'skier_fox', {
      gameMode: 'endless',
      startStageId: 'sunny-blue',
      forkMode: 'lock',
      progressiveDifficulty: false,
      terrainExperiment: {
        kind: 'sideSpur',
        spurTheme: 'treeHalfpipe',
        sideSign: 1,
      },
    });

    const tw = (sim as unknown as { trailWindow: TrailWindow }).trailWindow;
    const parent = tw.curr;
    const spur = parent.sideSpurs[0]!;
    expect(spur).toBeDefined();

    // Longer 240-360 m parent span with widened 11.4 m treeHalfpipe corridor & healthy pine island
    const spanLp = spur.parentEndS - spur.parentStartS;
    expect(spanLp).toBeGreaterThanOrEqual(SIDE_SPUR_MIN_SPAN_M);
    expect(spanLp).toBeLessThanOrEqual(SIDE_SPUR_MAX_SPAN_M);

    const midOverlap = { parentS: 0, parentD: 0, parentHw: 0, spurHw: 0 };
    spur.spine.sampleOverlapInfo(spur.length * 0.5, midOverlap);
    expect(midOverlap.spurHw).toBeCloseTo(11.4, 3);
    const islandWidth = Math.abs(midOverlap.parentD) - midOverlap.parentHw - midOverlap.spurHw;
    expect(islandWidth).toBeGreaterThanOrEqual(16);
    expect(islandWidth).toBeLessThanOrEqual(28);

    // S-curve meander stays active on treeHalfpipe (quarter-span asymmetry while preserving exact C1 endpoints)
    const q1Overlap = { parentS: 0, parentD: 0, parentHw: 0, spurHw: 0 };
    const q3Overlap = { parentS: 0, parentD: 0, parentHw: 0, spurHw: 0 };
    spur.spine.sampleOverlapInfo(spur.length * 0.25, q1Overlap);
    spur.spine.sampleOverlapInfo(spur.length * 0.75, q3Overlap);
    expect(Math.abs(Math.abs(q1Overlap.parentD) - Math.abs(q3Overlap.parentD))).toBeGreaterThan(2.0);

    // Entrance beacon wired to Wave 5A directional trailhead arrow lantern post
    const beacon = spur.landmarks.find((lm) => lm.id === `spur_beacon_${spur.id}`);
    expect(beacon).toBeDefined();
    expect(beacon!.visual.kind).toBe('procedural');
    if (beacon!.visual.kind === 'procedural') {
      expect(beacon!.visual.preset).toBe('lantern');
      expect(beacon!.visual.variant).toBe('trailhead');
    }
    expect(beacon!.yawPolicy).toBe('none');
    const peel = findSpurPeelOffRange(spur.spine);
    const entryFrame = createSpineFrameOut();
    parent.sampleSpineFrame(Math.max(spur.parentStartS, peel.entryPeelParentS - 8.0), entryFrame);
    expect(beacon!.yawRad).toBeCloseTo(entryFrame.yawRad + 0.45, 5);

    // Phase-locked de-cluttered treeHalfpipe choreography: unified ~54-58 m cadence, sweeping 3-gift
    // 32 m wall arcs, alternate-arc tilted wall gates, zero blue coping markers, zero boulders,
    // and at most 1 floor-clamped trough bear at the middle station.
    const cadence = computeHalfpipeCadence(
      spur.spine.featureStartS,
      spur.spine.featureEndS,
      spur.spine.getHalfpipeEnvelopeRampM(),
      true,
    );
    expect(cadence.stationCount).toBeGreaterThanOrEqual(3);
    expect(cadence.stationStepS).toBeGreaterThanOrEqual(53.5);
    expect(cadence.stationStepS).toBeLessThanOrEqual(58);

    const st = sim.getState();
    let spurPresents = 0;
    for (let i = 0; i < st.entities.presents.count; i++) {
      if (st.entities.presents.segmentIds[i] === spur.id) spurPresents++;
    }
    expect(spurPresents).toBeGreaterThanOrEqual(cadence.stationCount * 3);

    let blueMarkerCount = 0;
    let tiltedWallGates = 0;
    let leftWallGates = 0;
    let rightWallGates = 0;
    const proj = createSpineProjectionOut();
    for (let i = 0; i < st.entities.slalomGates.count; i++) {
      if (st.entities.slalomGates.markerStyle[i] === 1) {
        blueMarkerCount++;
      }
      if (st.entities.slalomGates.segmentIds[i] !== spur.id) continue;
      spur.projectXZ(st.entities.slalomGates.posX[i]!, st.entities.slalomGates.posZ[i]!, proj);
      if (proj.s < spur.spine.featureStartS || proj.s > spur.spine.featureEndS) continue;
      expect(st.entities.slalomGates.markerStyle[i]).toBe(0);
      expect(st.entities.slalomGates.halfWidth[i]!).toBeCloseTo(2.8, 4);
      if (proj.signedX < -2.0) leftWallGates++;
      if (proj.signedX > 2.0) rightWallGates++;
      tiltedWallGates++;
    }
    expect(blueMarkerCount).toBe(0);
    expect(tiltedWallGates).toBe(Math.ceil(cadence.stationCount / 2));
    expect(tiltedWallGates).toBeGreaterThanOrEqual(2);
    // Verify tilted halfpipe slalom gates genuinely alternate both -1 (left) and +1 (right) walls
    expect(leftWallGates).toBeGreaterThanOrEqual(1);
    expect(rightWallGates).toBeGreaterThanOrEqual(1);

    let spurBoulders = 0;
    for (let i = 0; i < st.entities.hazards.count; i++) {
      if (st.entities.hazards.segmentIds[i] !== spur.id) continue;
      const defId = st.entities.hazards.defIds[i];
      if (defId === 'boulder_small' || defId === 'boulder_large') {
        spurBoulders++;
      }
    }
    expect(spurBoulders).toBe(0);

    let spurBears = 0;
    for (let i = 0; i < st.entities.creatures.count; i++) {
      if (st.entities.creatures.segmentIds[i] === spur.id) {
        expect(st.entities.creatures.patrolHalfWidth?.[i]).toBeCloseTo(
          HALFPIPE_FLOOR_HALF_W_M * 0.85,
          4,
        );
        spurBears++;
      }
    }
    expect(spurBears).toBeGreaterThanOrEqual(1);
    expect(spurBears).toBeLessThanOrEqual(1);

    sim.dispose();
  });

  it('connects alternating left-right wall carves cleanly through an S-curved treeHalfpipe spur under 0.5x steering cap', () => {
    const sim = new SkiSimulation({
      seed: 3141,
      startStageId: 'sunny-blue',
      gameMode: 'endless',
      forkMode: 'lock',
      progressiveDifficulty: false,
    });
    sim.reset(3141, 'skier_fox', {
      gameMode: 'endless',
      startStageId: 'sunny-blue',
      forkMode: 'lock',
      progressiveDifficulty: false,
      terrainExperiment: {
        kind: 'sideSpur',
        spurTheme: 'treeHalfpipe',
        sideSign: 1,
        startInsideSpur: true,
      },
    });

    const tw = (sim as unknown as { trailWindow: TrailWindow }).trailWindow;
    const spur = tw.curr.sideSpurs[0]!;
    expect(spur).toBeDefined();
    expect(spur.spurTheme).toBe('treeHalfpipe');

    // Confirm real S-curve meander is present on this treeHalfpipe spur
    const q1 = { parentS: 0, parentD: 0, parentHw: 0, spurHw: 0 };
    const q3 = { parentS: 0, parentD: 0, parentHw: 0, spurHw: 0 };
    spur.spine.sampleOverlapInfo(spur.length * 0.25, q1);
    spur.spine.sampleOverlapInfo(spur.length * 0.75, q3);
    expect(Math.abs(Math.abs(q1.parentD) - Math.abs(q3.parentD))).toBeGreaterThan(2.0);

    expect(sim.seekFeatureForQA('terrain-feature')).toBe(true);
    expect(sim.getState().surfaceSample.segmentId).toBe(spur.id);

    const intent = createMutablePlayerIntent();
    intent.pushOff = true;
    sim.step(1 / 60, intent);
    intent.pushOff = false;

    const frame = createSpineFrameOut();
    const proj = createSpineProjectionOut();
    let minWallX = Infinity;
    let maxWallX = -Infinity;
    let traversedFullPipe = false;

    for (let tick = 0; tick < 900; tick++) {
      const st = sim.getState();
      expect(st.skierState, `tick=${tick}`).toBe('skiing');
      spur.projectXZ(st.currSkier.posX, st.currSkier.posZ, proj);

      if (proj.s >= spur.spine.featureStartS && proj.s <= spur.spine.featureEndS) {
        if (proj.signedX < minWallX) minWallX = proj.signedX;
        if (proj.signedX > maxWallX) maxWallX = proj.signedX;
      }
      if (proj.s >= spur.spine.featureEndS + 4) {
        traversedFullPipe = true;
        break;
      }

      // Simple lookahead steering controller strictly capped to |intent.steer| <= 0.5 (keyboard/tilt cap)
      const lookaheadS = Math.min(spur.length - 2, proj.s + 15);
      const targetX = spur.sampleSafeX(lookaheadS);
      spur.sampleSpineFrame(lookaheadS, frame);
      const tx = frame.posX + targetX * frame.rightX;
      const tz = frame.posZ + targetX * frame.rightZ;
      const desiredYaw = Math.atan2(-(tx - st.currSkier.posX), -(tz - st.currSkier.posZ));
      const yawErr = wrapAngle(desiredYaw - st.currSkier.headingRad);
      intent.steer = clamp(-yawErr * 1.35, -0.5, 0.5);
      expect(Math.abs(intent.steer)).toBeLessThanOrEqual(0.5);

      sim.step(1 / 60, intent);
    }

    const finalState = sim.getState();
    let passedWallGates = 0;
    for (let i = 0; i < finalState.entities.slalomGates.count; i++) {
      if (
        finalState.entities.slalomGates.segmentIds[i] === spur.id &&
        finalState.entities.slalomGates.markerStyle[i] === 0 &&
        finalState.entities.slalomGates.passed[i] === 1
      ) {
        passedWallGates++;
      }
    }
    expect(traversedFullPipe).toBe(true);
    expect(minWallX).toBeLessThan(-4.5);
    expect(maxWallX).toBeGreaterThan(4.5);
    expect(finalState.carriedCount).toBeGreaterThanOrEqual(6);
    expect(passedWallGates).toBeGreaterThanOrEqual(2);

    sim.dispose();
  });

  it('spawns zero blue marker flags, keeps generous entry/mouth clearance, anchors lantern + breadcrumbs, and declutters choreography across all 12 stage/theme/side cases', () => {
    const cases: ReadonlyArray<{
      seed: number;
      stageId: string;
      theme: SideSpurTheme;
      sideSign?: -1 | 1;
    }> = [
      { seed: 1042, stageId: 'sunny-blue', theme: 'powderGully', sideSign: 1 },
      { seed: 1042, stageId: 'sunny-blue', theme: 'powderGully', sideSign: -1 },
      { seed: 2048, stageId: 'granite-gorge', theme: 'treeHalfpipe', sideSign: 1 },
      { seed: 2048, stageId: 'granite-gorge', theme: 'powderGully', sideSign: -1 },
      { seed: 3141, stageId: 'sunny-blue', theme: 'treeHalfpipe', sideSign: 1 },
      { seed: 3141, stageId: 'sunny-blue', theme: 'treeHalfpipe', sideSign: -1 },
      { seed: 4096, stageId: 'powder-bowl', theme: 'treeHalfpipe', sideSign: 1 },
      { seed: 4096, stageId: 'powder-bowl', theme: 'powderGully', sideSign: 1 },
      { seed: 1042, stageId: 'blizzard-ridge', theme: 'treeHalfpipe' },
      { seed: 1042, stageId: 'blizzard-ridge', theme: 'powderGully' },
      { seed: 2048, stageId: 'icy-black', theme: 'treeHalfpipe' },
      { seed: 2048, stageId: 'icy-black', theme: 'powderGully' },
    ];

    const peelOut = createSpurPeelOffRangeOut();
    const parentProj = createSpineProjectionOut();
    const spurProj = createSpineProjectionOut();
    const overlap = { parentS: 0, parentD: 0, parentHw: 0, spurHw: 0 };

    for (const c of cases) {
      const sim = new SkiSimulation({
        seed: c.seed,
        startStageId: c.stageId,
        gameMode: 'endless',
        forkMode: 'lock',
        progressiveDifficulty: false,
      });
      sim.reset(c.seed, 'skier_fox', {
        gameMode: 'endless',
        startStageId: c.stageId,
        forkMode: 'lock',
        progressiveDifficulty: false,
        terrainExperiment: {
          kind: 'sideSpur',
          spurTheme: c.theme,
          sideSign: c.sideSign,
        },
      });

      const tw = (sim as unknown as { trailWindow: TrailWindow }).trailWindow;
      const parent = tw.curr;
      const spur = parent.sideSpurs[0]!;
      const label = `seed=${c.seed} stage=${c.stageId} theme=${c.theme} side=${c.sideSign ?? 'auto'}`;
      expect(spur, label).toBeDefined();
      const sideSign: -1 | 1 = spur.spine.sideSpurSideSign < 0 ? -1 : 1;

      const peel = findSpurPeelOffRange(spur.spine, peelOut);
      expect(peel).toBe(peelOut);
      expect(peel.entryPeelS, label).toBeGreaterThan(0);
      expect(peel.exitRejoinS, label).toBeGreaterThan(peel.entryPeelS + 20);

      const st = sim.getState();
      const gates = st.entities.slalomGates;
      let anyBlueGateCount = 0;
      const spurScoringGateS: number[] = [];
      let tiltedWallGates = 0;
      for (let i = 0; i < gates.count; i++) {
        if (gates.markerStyle[i] === 1) {
          anyBlueGateCount++;
        }
        const gx = gates.posX[i]!;
        const gz = gates.posZ[i]!;
        if (gates.segmentIds[i] === parent.id) {
          parent.projectXZ(gx, gz, parentProj);
          const inEntryMouth =
            parentProj.s >= peel.entryPeelParentS - 18 &&
            parentProj.s <= peel.entryPeelParentS + 26;
          const inExitMouth =
            parentProj.s >= peel.exitRejoinParentS - 26 &&
            parentProj.s <= peel.exitRejoinParentS + 18;
          expect(
            inEntryMouth || inExitMouth,
            `${label} main-trail gate#${i} at parentS=${parentProj.s.toFixed(1)} encroaches spur mouth`,
          ).toBe(false);
        } else if (gates.segmentIds[i] === spur.id && gates.markerStyle[i] === 0) {
          spur.projectXZ(gx, gz, spurProj);
          spurScoringGateS.push(spurProj.s);
          if (
            c.theme === 'treeHalfpipe' &&
            spurProj.s >= spur.spine.featureStartS &&
            spurProj.s <= spur.spine.featureEndS
          ) {
            tiltedWallGates++;
          }
        }
      }

      // ZERO blue markerStyle === 1 flags spawned anywhere in the simulation
      expect(anyBlueGateCount, `${label} zero blue marker flags`).toBe(0);
      spurScoringGateS.sort((a, b) => a - b);
      expect(spurScoringGateS.length, `${label} scoring gates`).toBeGreaterThanOrEqual(2);

      // Directional trailhead wooden arrow lantern sits at the outer main-trail edge near peel-off
      const beacon = spur.landmarks.find((lm) => lm.id === `spur_beacon_${spur.id}`);
      expect(beacon, `${label} beacon`).toBeDefined();
      parent.projectXZ(beacon!.worldX, beacon!.worldZ, parentProj);
      const expectedLanternParentS = Math.max(spur.parentStartS, peel.entryPeelParentS - 8.0);
      expect(Math.abs(parentProj.s - expectedLanternParentS), `${label} lantern parentS`).toBeLessThan(2.5);
      expect(parentProj.signedX * sideSign, `${label} lantern outer edge`).toBeGreaterThan(
        parentProj.halfWidth + 0.5,
      );
      expect(parentProj.signedX * sideSign, `${label} lantern near edge`).toBeLessThan(
        parentProj.halfWidth + 2.0,
      );

      // First 3 entry breadcrumb gifts sit around [peel.entryPeelS - 4, +5, +14], near real peel-off mouth
      const spurGifts: Array<{ s: number; x: number; z: number }> = [];
      for (let i = 0; i < st.entities.presents.count; i++) {
        if (st.entities.presents.segmentIds[i] !== spur.id) continue;
        const px = st.entities.presents.posX[i]!;
        const pz = st.entities.presents.posZ[i]!;
        spur.projectXZ(px, pz, spurProj);
        spurGifts.push({ s: spurProj.s, x: px, z: pz });
      }
      spurGifts.sort((a, b) => a.s - b.s);
      expect(spurGifts.length, `${label} spur gifts`).toBeGreaterThanOrEqual(3);
      for (let k = 0; k < 3; k++) {
        const gift = spurGifts[k]!;
        const expectedOffset = k === 0 ? -4 : k === 1 ? 5 : 14;
        const expectedS = clamp(peel.entryPeelS + expectedOffset, 4, Math.max(4, spur.length - 24));
        expect(Math.abs(gift.s - expectedS), `${label} crumb#${k} s`).toBeLessThan(1.5);
        expect(spur.spine.sampleOverlapInfo(gift.s, overlap)).toBe(true);
        // Never down the center of the main trail: |parentD| is near parentHw (at least parentHw * 0.5)
        expect(Math.abs(overlap.parentD), `${label} crumb#${k} |parentD|`).toBeGreaterThan(
          Math.max(4.0, overlap.parentHw * 0.5),
        );
        parent.projectXZ(gift.x, gift.z, parentProj);
        expect(parentProj.signedX * sideSign, `${label} crumb#${k} parent signedX`).toBeGreaterThan(
          Math.max(4.0, parentProj.halfWidth * 0.5),
        );
      }

      // Generous entry clearance: first scoring slalom gate sits >= 25 m downstream of last entry breadcrumb
      const lastCrumbS = spurGifts[2]!.s;
      expect(
        spurScoringGateS[0]! - lastCrumbS,
        `${label} entry clearance before first scoring gate`,
      ).toBeGreaterThanOrEqual(25);

      // Theme-specific de-cluttered choreography invariants
      let spurBoulders = 0;
      for (let i = 0; i < st.entities.hazards.count; i++) {
        if (st.entities.hazards.segmentIds[i] !== spur.id) continue;
        const defId = st.entities.hazards.defIds[i];
        if (defId === 'boulder_small' || defId === 'boulder_large') {
          spurBoulders++;
        }
      }
      expect(spurBoulders, `${label} spur boulders`).toBe(0);

      if (c.theme === 'treeHalfpipe') {
        const cadence = computeHalfpipeCadence(
          spur.spine.featureStartS,
          spur.spine.featureEndS,
          spur.spine.getHalfpipeEnvelopeRampM(),
          true,
        );
        expect(tiltedWallGates, `${label} tiltedWallGates`).toBe(
          Math.ceil(cadence.stationCount / 2),
        );
        expect(tiltedWallGates, `${label} tiltedWallGates >= 2`).toBeGreaterThanOrEqual(2);
        expect(spurGifts.length, `${label} spurPresents`).toBeGreaterThanOrEqual(
          cadence.stationCount * 3,
        );
        let spurBears = 0;
        for (let i = 0; i < st.entities.creatures.count; i++) {
          if (st.entities.creatures.segmentIds[i] === spur.id) spurBears++;
        }
        expect(spurBears, `${label} spurBears <= 1`).toBeLessThanOrEqual(1);
      } else {
        expect(spurScoringGateS.length, `${label} powderGully scoring gates <= 3`).toBeLessThanOrEqual(3);
      }

      // QA seek for non-startInsideSpur lands upstream of real peel-off mouth on the main trail
      expect(sim.seekFeatureForQA('terrain-feature'), `${label} QA seek`).toBe(true);
      const afterSeek = sim.getState();
      parent.projectXZ(afterSeek.currSkier.posX, afterSeek.currSkier.posZ, parentProj);
      expect(
        Math.abs(parentProj.s - Math.max(12, peel.entryPeelParentS - 22)),
        `${label} QA s`,
      ).toBeLessThan(2.5);
      expect(
        Math.abs(parentProj.signedX - sideSign * Math.min(5.0, peel.entryPeelParentHw * 0.4)),
        `${label} QA signedX`,
      ).toBeLessThan(1.5);

      sim.dispose();
    }
  });

  it('maintains smooth pisteWeight, powderWeight, and height gradients across the SideSpur fork apron (zero rectangular/L-seam)', () => {
    const win = new TrailWindow(1042, 'sunny-blue', undefined, undefined, false);
    const field = new MountainField(win);
    win.reset(1042, 'sunny-blue', {
      forkMode: 'lock',
      terrainExperiment: { kind: 'sideSpur', spurTheme: 'powderGully', sideSign: 1 },
    });

    const parent = win.curr;
    const spur = parent.sideSpurs[0]!;
    expect(spur).toBeDefined();
    const peel = findSpurPeelOffRange(spur.spine, createSpurPeelOffRangeOut());
    const peelFrame = createSpineFrameOut();
    parent.sampleSpineFrame(peel.entryPeelParentS, peelFrame);

    // Sample an 80x100 m region spanning the full entry fork apron (both 2D grid & 1D strip path)
    const cols = 80;
    const rows = 100;
    const step = 1.0;
    const ox = Math.floor(peelFrame.posX) - 20;
    const oz = Math.floor(peelFrame.posZ) - 70;
    const grid = createTerrainGridSampleOut(cols, rows);
    field.sampleColumnGrid(ox, oz, cols, rows, step, 0, grid, false);

    const strip = createTerrainGridSampleOut(cols, 1);
    let maxPisteWStep = 0;
    let maxPowderWStep = 0;
    let maxHeightStep = 0;
    let maxStripPowderDiff = 0;

    for (let r = 0; r < rows; r++) {
      field.sampleColumnGrid(ox, oz + r * step, cols, 1, step, 0, strip, true);
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const diffPod = Math.abs(strip.powderWeight[c]! - grid.powderWeight[i]!);
        if (diffPod > maxStripPowderDiff) maxStripPowderDiff = diffPod;

        if (c + 1 < cols) {
          const dPw = Math.abs(grid.pisteWeight[i + 1]! - grid.pisteWeight[i]!);
          const dPod = Math.abs(grid.powderWeight[i + 1]! - grid.powderWeight[i]!);
          const dH = Math.abs(grid.heights[i + 1]! - grid.heights[i]!);
          if (dPw > maxPisteWStep) maxPisteWStep = dPw;
          if (dPod > maxPowderWStep) maxPowderWStep = dPod;
          if (dH > maxHeightStep) maxHeightStep = dH;
        }
        if (r + 1 < rows) {
          const dPw = Math.abs(grid.pisteWeight[i + cols]! - grid.pisteWeight[i]!);
          const dPod = Math.abs(grid.powderWeight[i + cols]! - grid.powderWeight[i]!);
          const dH = Math.abs(grid.heights[i + cols]! - grid.heights[i]!);
          if (dPw > maxPisteWStep) maxPisteWStep = dPw;
          if (dPod > maxPowderWStep) maxPowderWStep = dPod;
          if (dH > maxHeightStep) maxHeightStep = dH;
        }
      }
    }

    // Smooth continuous transitions across the fork apron (previously maxPowderWStep hit 1.000!)
    expect(maxPisteWStep).toBeLessThan(0.2);
    expect(maxPowderWStep).toBeLessThan(0.22);
    expect(maxHeightStep).toBeLessThan(0.8);
    expect(maxStripPowderDiff).toBeLessThan(1e-4);
  });
});
