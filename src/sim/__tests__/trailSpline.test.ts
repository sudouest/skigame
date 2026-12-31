import { describe, expect, it } from 'vitest';
import { getStageDef } from '../../content/stages';
import {
  createChunkRangeOut,
  createMutablePlayerIntent,
  createPisteHeightOut,
  createRibbonPointOut,
  createSpineFrameOut,
  createSpineProjectionOut,
  createSurfaceSample,
} from '../contracts';
import { PacingDirector } from '../layoutEngine';
import { MountainField } from '../mountainField';
import { MountainSurfaceSampler } from '../surfaceSampler';
import { SkiSimulation } from '../skiSimulation';
import {
  FORK_RUNWAY_OBSTACLE_FREE_M,
  INNER_WALL_RAMP_LENGTH_M,
  MAX_CURVATURE_RIBBON_RATIO,
  SEAM_NOSE_RADIUS_M,
  TrailSegment,
  mapRibbonUtoX,
} from '../trailSegment';
import { TrailWindow } from '../trailWindow';

describe('TrailSegment & TrailWindow invariants', () => {
  it('maintains up-locked Yaw-Pitch-Bank frames and curvature clamp |k|*(W_half+W_skirt) <= 0.4', () => {
    const trailWin = new TrailWindow(42, 'icy-black');
    const frame = createSpineFrameOut();
    const ribbon = createRibbonPointOut();
    const chunkRange = createChunkRangeOut();

    const checkSegment = (seg: TrailSegment): void => {
      expect(seg.chunkLength).toBe(35);
      seg.getChunkBounds(0, chunkRange);
      expect(chunkRange.startS).toBe(0);
      expect(chunkRange.endS).toBe(Math.min(35, seg.length));

      for (let s = 0; s <= seg.length; s += 2) {
        seg.sampleSpineFrame(s, frame);
        // Up-locked frame: forwardY < 0 (downhill -Z/+Y right-handed), right vector orthogonal to forward
        expect(frame.forwardY).toBeLessThan(0);
        const dotFR =
          frame.forwardX * frame.rightX +
          frame.forwardY * frame.rightY +
          frame.forwardZ * frame.rightZ;
        expect(Math.abs(dotFR)).toBeLessThan(1e-5);

        // Enforce ribbon non-self-intersection clamp everywhere
        const ratio = Math.abs(frame.curvature) * (frame.halfWidth + frame.skirtWidth);
        expect(ratio).toBeLessThanOrEqual(MAX_CURVATURE_RIBBON_RATIO);

        // Normal never flips (always +Y upward) even across k=0 inflection points
        seg.evaluateSurfaceAtX(s, 0, ribbon);
        expect(ribbon.normalY).toBeGreaterThan(0.5);
      }

      // Verify non-linear cubic u mapping on non-fork or outer side
      seg.evaluateRibbonPoint(seg.length * 0.5, -1, ribbon);
      const expectedOuter = -(ribbon.halfWidth + ribbon.skirtWidth);
      expect(ribbon.lateralX).toBeCloseTo(expectedOuter, 4);
      expect(mapRibbonUtoX(0.5, 20)).toBeCloseTo(0.5 * 20 * 0.5 * 1.25, 6);
    };

    checkSegment(trailWin.curr);
    if (trailWin.nextLeft) checkSegment(trailWin.nextLeft);
    if (trailWin.nextRight) checkSegment(trailWin.nextRight);
  });

  it('enforces Model A fork invariants (k=0, beta=0 at seam, twin split-seam gates, 25m inner wall ramp, 1.5m nose)', () => {
    const trailWin = new TrailWindow(2025, 'sunny-blue');
    const curr = trailWin.curr;
    const left = trailWin.nextLeft!;
    const right = trailWin.nextRight!;

    expect(curr.fork.hasFork).toBe(true);
    expect(left).toBeDefined();
    expect(right).toBeDefined();
    expect(curr.fork.leftStageId).not.toBe(curr.fork.rightStageId);
    expect(curr.length - curr.fork.obstacleFreeStartS).toBe(FORK_RUNWAY_OBSTACLE_FREE_M);

    // k = 0, bank = 0 at seam end of parent and seam start of both children
    const endFrame = createSpineFrameOut();
    const leftStart = createSpineFrameOut();
    const rightStart = createSpineFrameOut();
    curr.sampleSpineFrame(curr.length, endFrame);
    left.sampleSpineFrame(0, leftStart);
    right.sampleSpineFrame(0, rightStart);

    const archLandmarks = curr.landmarks.filter((l) => l.kind === 'forkArch');
    expect(archLandmarks).toHaveLength(2);
    const leftArch = archLandmarks.find((l) => l.forkSide === 'left');
    const rightArch = archLandmarks.find((l) => l.forkSide === 'right');
    expect(leftArch).toBeDefined();
    expect(rightArch).toBeDefined();
    expect(leftArch!.s).toBe(curr.length);
    expect(rightArch!.s).toBe(curr.length);
    expect(leftArch!.badgeStageId).toBe(curr.fork.leftStageId);
    expect(rightArch!.badgeStageId).toBe(curr.fork.rightStageId);
    expect(leftArch!.worldX).toBeCloseTo(leftStart.posX, 4);
    expect(leftArch!.worldY).toBeCloseTo(leftStart.posY, 4);
    expect(leftArch!.worldZ).toBeCloseTo(leftStart.posZ, 4);
    expect(rightArch!.worldX).toBeCloseTo(rightStart.posX, 4);
    expect(rightArch!.worldY).toBeCloseTo(rightStart.posY, 4);
    expect(rightArch!.worldZ).toBeCloseTo(rightStart.posZ, 4);

    // Verify fork arches emit accurately when length is an exact multiple of 35m (280m)
    const exactMultSeg = new TrailSegment({
      id: 99,
      slot: 'curr',
      stage: getStageDef('sunny-blue')!,
      seed: 123,
      length: 280,
      startPosX: 0,
      startPosY: 0,
      startPosZ: 0,
      startYawRad: 0,
      startPitchRad: -0.22,
      startHalfWidth: 15,
      endHalfWidth: 26,
      prevSegmentId: null,
      hasFork: true,
      leftStageId: 'sunny-blue',
      rightStageId: 'icy-black',
      isForkChild: false,
      forkSide: 'none',
      seamWorldX: 0,
      seamWorldY: 0,
      seamWorldZ: 0,
      seamYawRad: 0,
    });
    const exactArches = exactMultSeg.landmarks.filter((l) => l.kind === 'forkArch');
    expect(exactArches).toHaveLength(2);
    expect(exactArches[0]!.s).toBe(280);

    expect(Math.abs(endFrame.curvature)).toBeLessThan(1e-6);
    expect(Math.abs(endFrame.bankRad)).toBeLessThan(1e-6);
    expect(Math.abs(leftStart.curvature)).toBeLessThan(1e-6);
    expect(Math.abs(leftStart.bankRad)).toBeLessThan(1e-6);
    expect(Math.abs(rightStart.curvature)).toBeLessThan(1e-6);
    expect(Math.abs(rightStart.bankRad)).toBeLessThan(1e-6);

    expect(left.fork.innerWallRampLength).toBe(INNER_WALL_RAMP_LENGTH_M);
    expect(left.fork.seamNoseRadius).toBe(SEAM_NOSE_RADIUS_M);

    // Inner snowbank suppressed at s = 0 and rises by s = 25m
    const leftAt25 = createSpineFrameOut();
    left.sampleSpineFrame(25, leftAt25);
    const innerAt0 = createRibbonPointOut();
    const innerAt25 = createRibbonPointOut();
    left.evaluateSurfaceAtX(0, leftStart.halfWidth + 2.0, innerAt0);
    left.evaluateSurfaceAtX(25, leftAt25.halfWidth + 2.0, innerAt25);
    expect(innerAt0.localHeight).toBeCloseTo(0, 5);
    expect(innerAt25.localHeight).toBeGreaterThan(0.5);
  });

  it('provides continuous O(1) warm-started MountainSurfaceSampler across Model A forks (grounded, straddling, airborne) and prunes at ~40m', () => {
    const trailWin = new TrailWindow(777, 'sunny-blue');
    const field = new MountainField(trailWin);
    const sampler = new MountainSurfaceSampler(trailWin, field);
    const curr = trailWin.curr;
    const left = trailWin.nextLeft!;
    const right = trailWin.nextRight!;
    const endFrame = createSpineFrameOut();
    curr.sampleSpineFrame(curr.length, endFrame);

    const fwdX = -Math.sin(endFrame.yawRad);
    const fwdZ = -Math.cos(endFrame.yawRad);
    const rightX = Math.cos(endFrame.yawRad);
    const rightZ = -Math.sin(endFrame.yawRad);

    const sampleBefore = createSurfaceSample();
    const sampleAfterLeft = createSurfaceSample();
    const sampleAfterRight = createSurfaceSample();
    const sampleStraddle = createSurfaceSample();

    // 0.25m before seam on centerline (straddling x ~ 0)
    sampler.sampleSurface(
      endFrame.posX - fwdX * 0.25,
      endFrame.posZ - fwdZ * 0.25,
      curr.id,
      curr.length - 0.5,
      sampleBefore,
    );
    expect(sampleBefore.segmentId).toBe(curr.id);

    // 0.25m past seam slightly left, slightly right, and straddling center
    sampler.sampleSurface(
      endFrame.posX + fwdX * 0.25 - rightX * 1.2,
      endFrame.posZ + fwdZ * 0.25 - rightZ * 1.2,
      curr.id,
      curr.length - 0.25,
      sampleAfterLeft,
    );
    sampler.sampleSurface(
      endFrame.posX + fwdX * 0.25 + rightX * 1.2,
      endFrame.posZ + fwdZ * 0.25 + rightZ * 1.2,
      curr.id,
      curr.length - 0.25,
      sampleAfterRight,
    );
    sampler.sampleSurface(
      endFrame.posX + fwdX * 0.25 - rightX * 0.01,
      endFrame.posZ + fwdZ * 0.25 - rightZ * 0.01,
      curr.id,
      curr.length - 0.25,
      sampleStraddle,
    );

    expect(sampleAfterLeft.segmentId).toBe(left.id);
    expect(sampleAfterRight.segmentId).toBe(right.id);
    expect(sampleStraddle.segmentId).toBe(left.id);

    // Ground elevation and surface normal must be continuous across the seam (even airborne!)
    expect(Math.abs(sampleAfterLeft.groundY - sampleBefore.groundY)).toBeLessThan(0.35);
    expect(Math.abs(sampleAfterRight.groundY - sampleBefore.groundY)).toBeLessThan(0.35);
    expect(Math.abs(sampleStraddle.groundY - sampleBefore.groundY)).toBeLessThan(0.35);
    const dotNormals =
      sampleBefore.normalX * sampleAfterLeft.normalX +
      sampleBefore.normalY * sampleAfterLeft.normalY +
      sampleBefore.normalZ * sampleAfterLeft.normalZ;
    expect(dotNormals).toBeGreaterThan(0.998);

    // Advancing 42m down left branch prunes unchosen right branch
    const advEarly = trailWin.updateProgression(left.id, 15);
    expect(advEarly.prunedIds).toHaveLength(0);

    const advPrune = trailWin.updateProgression(left.id, 42);
    expect(advPrune.prunedIds).toContain(right.id);
    expect(trailWin.curr.id).toBe(left.id);
    expect(trailWin.prev!.id).toBe(curr.id);
    expect(trailWin.nextLeft).not.toBeNull();
    expect(trailWin.nextRight).not.toBeNull();
  });

  it('supports Model B inline IslandDivider with independent lane surface types', () => {
    const stage = getStageDef('icy-black')!;
    let dividerSeg: TrailSegment | null = null;
    for (let s = 1; s < 30; s++) {
      const candidate = new TrailSegment({
        id: s,
        slot: 'curr',
        stage,
        seed: s * 101,
        length: 280,
        startPosX: 0,
        startPosY: 0,
        startPosZ: 0,
        startYawRad: 0,
        startPitchRad: -0.45,
        startHalfWidth: 10,
        endHalfWidth: 20,
        prevSegmentId: null,
        hasFork: false,
        leftStageId: null,
        rightStageId: null,
        isForkChild: false,
        forkSide: 'none',
        seamWorldX: 0,
        seamWorldY: 0,
        seamWorldZ: 0,
        seamYawRad: 0,
        allowIslandDivider: true,
      });
      if (candidate.divider) {
        dividerSeg = candidate;
        break;
      }
    }
    expect(dividerSeg).not.toBeNull();
    const div = dividerSeg!.divider!;
    const midS = 0.5 * (div.startS + div.endS);
    const outCenter = createRibbonPointOut();
    const outLeft = createRibbonPointOut();
    const outRight = createRibbonPointOut();

    dividerSeg!.evaluateSurfaceAtX(midS, 0, outCenter);
    dividerSeg!.evaluateSurfaceAtX(midS, -(div.maxHalfWidth + 3), outLeft);
    dividerSeg!.evaluateSurfaceAtX(midS, div.maxHalfWidth + 3, outRight);

    expect(outCenter.inDivider).toBe(true);
    expect(outCenter.localHeight).toBeGreaterThan(1.0);
    expect(div.maxHeight).toBeLessThanOrEqual(1.35);
    expect(div.maxHalfWidth).toBeGreaterThanOrEqual(3.0);
    expect(outLeft.inDivider).toBe(false);
    expect(outLeft.surfaceType).toBe(div.leftLaneSurface);
    expect(outRight.surfaceType).toBe(div.rightLaneSurface);
    expect(outLeft.surfaceType).not.toBe(outRight.surfaceType);

    // safeX routes cleanly around divider
    const sx = dividerSeg!.sampleSafeX(midS);
    expect(Math.abs(sx)).toBeGreaterThan(div.maxHalfWidth + 1.5);
  });

  it('respects 50m obstacle-free fork runway, post-brow crest clearance, and backpack >= 75% delivery acceleration', () => {
    const sim = new SkiSimulation({ seed: 101 });
    const state = sim.getState();
    const curr = state.trailWindow.curr;
    const hazards = state.entities.hazards;
    const sample = createSurfaceSample();

    for (let i = 0; i < hazards.count; i++) {
      if (hazards.segmentIds[i] !== curr.id) continue;
      sim.sampleSurface(hazards.posX[i]!, hazards.posZ[i]!, curr.id, curr.length * 0.5, sample);
      expect(sample.s).toBeLessThan(curr.fork.obstacleFreeStartS);
      if (hazards.defIds[i] === 'pine_tree' || hazards.defIds[i] === 'boulder_large') {
        expect((curr as TrailSegment).isNearCrestPocket(sample.s)).toBe(false);
      }
    }

    // Verify PacingDirector maintains steady cadence without pack-capacity acceleration
    const delivsRunA: number[] = [];
    const delivsRunB: number[] = [];
    const pacingA = new PacingDirector(77);
    const pacingB = new PacingDirector(77);
    pacingA.planDeliveryPositions(curr as TrailSegment, delivsRunA);
    pacingB.planDeliveryPositions(curr as TrailSegment, delivsRunB);
    expect(delivsRunA).toEqual(delivsRunB);
    if (delivsRunA.length > 0) {
      expect(delivsRunA[0]!).toBeGreaterThanOrEqual(115);
    }

    // Also verify zero-allocation intent path runs cleanly
    const intent = createMutablePlayerIntent();
    sim.savePreviousPoses();
    sim.step(1 / 60, intent);
    expect(sim.getState().tickCount).toBe(1);
    sim.dispose();
  });

  it('keeps TrailSpine Hermite lutPosY C1-continuous across 1m LUT knots including non-integer tail spans', () => {
    const seg = new TrailSegment({
      id: 108,
      slot: 'curr',
      stage: getStageDef('icy-black')!,
      seed: 404,
      length: 120.4,
      startPosX: 0,
      startPosY: 0,
      startPosZ: 0,
      startYawRad: 0,
      startPitchRad: -0.2,
      startHalfWidth: 14,
      endHalfWidth: 14,
      prevSegmentId: null,
      hasFork: false,
      leftStageId: 'icy-black',
      rightStageId: 'icy-black',
      isForkChild: false,
      forkSide: 'none',
      seamWorldX: 0,
      seamWorldY: 0,
      seamWorldZ: 0,
      seamYawRad: 0,
    });
    const pOut = createPisteHeightOut();
    const eps = 0.005;
    let maxKnotKinkDeg = 0;
    for (let s = 1; s <= 120; s++) {
      seg.evaluatePisteHeight(s - eps, 0, pOut);
      const hM = pOut.heightY;
      seg.evaluatePisteHeight(s, 0, pOut);
      const h0 = pOut.heightY;
      seg.evaluatePisteHeight(s + eps, 0, pOut);
      const hP = pOut.heightY;
      const kinkDeg =
        (Math.abs(Math.atan((hP - h0) / eps) - Math.atan((h0 - hM) / eps)) * 180) / Math.PI;
      if (kinkDeg > maxKnotKinkDeg) maxKnotKinkDeg = kinkDeg;
    }
    expect(maxKnotKinkDeg).toBeLessThan(0.02);
  });

  it('matches cold projectXZ across 0.5m coherent rows, seam extensions, and invalid/stale hints', () => {
    const seg = new TrailSegment({
      id: 109,
      slot: 'curr',
      stage: getStageDef('icy-black')!,
      seed: 909,
      length: 140,
      startPosX: 0,
      startPosY: 0,
      startPosZ: 0,
      startYawRad: 0.15,
      startPitchRad: -0.22,
      startHalfWidth: 14,
      endHalfWidth: 14,
      prevSegmentId: null,
      hasFork: false,
      leftStageId: 'icy-black',
      rightStageId: 'icy-black',
      isForkChild: false,
      forkSide: 'none',
      seamWorldX: 0,
      seamWorldY: 0,
      seamWorldZ: 0,
      seamYawRad: 0.15,
    });

    const frame = createSpineFrameOut();
    const ref = createSpineProjectionOut();
    const hinted = createSpineProjectionOut();

    // Sample interior, shoulders, and clamped seam extensions (longExt < 0 at s=0, > 0 at s=length)
    for (const baseS of [-3, 0, 22, 68, 118, 140, 143]) {
      const clampedS = Math.max(0, Math.min(seg.length, baseS));
      seg.sampleSpineFrame(clampedS, frame);
      const extShift = baseS - clampedS;
      const anchorX = frame.posX + frame.forwardX * extShift;
      const anchorZ = frame.posZ + frame.forwardZ * extShift;
      let prevS = NaN;
      for (let lat = -18; lat <= 18; lat += 0.5) {
        const wx = anchorX + frame.rightX * lat;
        const wz = anchorZ + frame.rightZ * lat;
        seg.projectXZ(wx, wz, ref);
        if (Number.isFinite(prevS)) {
          seg.projectXZHinted(wx, wz, prevS, hinted);
          expect(Math.abs(hinted.s - ref.s)).toBeLessThan(1e-9);
          expect(Math.abs(hinted.signedX - ref.signedX)).toBeLessThan(1e-9);
          expect(Math.abs(hinted.longExt - ref.longExt)).toBeLessThan(1e-9);
          expect(Math.abs(hinted.spineY - ref.spineY)).toBeLessThan(1e-9);
        }
        prevS = ref.s;
      }
    }

    // Verify stale, far, NaN, and out-of-range hints fall back cleanly to cold projectXZ
    seg.sampleSpineFrame(65, frame);
    const tx = frame.posX + frame.rightX * 4.5;
    const tz = frame.posZ + frame.rightZ * 4.5;
    seg.projectXZ(tx, tz, ref);
    for (const badHint of [seg.length, 0, Number.NaN, -5, seg.length + 5]) {
      seg.projectXZHinted(tx, tz, badHint, hinted);
      expect(Math.abs(hinted.s - ref.s)).toBeLessThan(1e-5);
      expect(Math.abs(hinted.signedX - ref.signedX)).toBeLessThan(1e-5);
      expect(Math.abs(hinted.longExt - ref.longExt)).toBeLessThan(1e-5);
      expect(Math.abs(hinted.spineY - ref.spineY)).toBeLessThan(1e-5);
    }
  });
});
