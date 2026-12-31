import { describe, expect, it } from 'vitest';
import {
  CAMPAIGN_STAGES,
  STAGE_BLIZZARD_RIDGE,
  STAGE_GOAL_BASIN,
  STAGE_GRANITE_GORGE,
  STAGE_ICY_BLACK,
  STAGE_POWDER_BOWL,
  STAGE_SUNNY_BLUE,
} from '../../content/stages';
import {
  createPisteHeightOut,
  createRibbonPointOut,
  createSpineFrameOut,
  createSpineProjectionOut,
  type CampaignTreeConfig,
  type SpineCorridorSideView,
  type SpineCrevasseCutoutView,
  type SpineMacroNodesView,
} from '../contracts';
import {
  TrailSpine,
  computeHalfpipeCadence,
  computeHalfpipeFraming,
  computeHalfpipeWeavePath,
  computeSideSpurWeavePath,
  createConvergentSideSpurPolyline,
  evaluateHalfpipeWeaveX,
  evaluateSideSpurWeaveX,
  findSpurPeelOffRange,
  findSpurSeparatedRange,
  getHalfpipeWeaveStationLane,
  getSideSpurWeaveStationLane,
  mapRibbonUtoX,
  type TrailSpineConfig,
} from '../trailSpine';

/**
 * Pure-JS 64-bit FNV-1a hasher (zero Node-only imports) that quantizes float64 values
 * (~3.6e-12 relative precision) so 1-ULP transcendental differences across V8/Node versions
 * (e.g. Math.pow on Node 22 vs 24) hash identically while still catching sub-nanometer drift.
 */
class BitHasher {
  private readonly buf = new ArrayBuffer(8);
  private readonly view = new DataView(this.buf);
  private hash = 0xcbf29ce484222325n;
  private static readonly PRIME = 0x100000001b3n;
  private static readonly MASK = 0xffffffffffffffffn;

  byte(b: number): this {
    this.hash ^= BigInt(b & 0xff);
    this.hash = (this.hash * BitHasher.PRIME) & BitHasher.MASK;
    return this;
  }

  i32(n: number): this {
    this.view.setInt32(0, n, true);
    for (let i = 0; i < 4; i++) this.byte(this.view.getUint8(i));
    return this;
  }

  bool(b: boolean): this {
    return this.byte(b ? 1 : 0);
  }

  f32(n: number): this {
    this.view.setFloat32(0, Math.abs(n) < 1e-12 ? 0 : n, true);
    for (let i = 0; i < 4; i++) this.byte(this.view.getUint8(i));
    return this;
  }

  f64(n: number): this {
    if (Number.isNaN(n)) {
      this.view.setBigUint64(0, 0x7ff8000000000000n, true);
    } else if (!Number.isFinite(n)) {
      this.view.setFloat64(0, n, true);
    } else if (Math.abs(n) < 1e-12) {
      this.view.setBigUint64(0, 0n, true);
    } else {
      this.view.setFloat64(0, n, true);
      // Round away the bottom 14 mantissa bits (~3.6e-12 relative precision) so 1-ULP
      // transcendental differences across V8/Node versions (e.g. Math.pow on Node 22 vs 24)
      // hash identically while still catching sub-nanometer geometry drift.
      const raw = this.view.getBigUint64(0, true);
      const sign = raw & 0x8000000000000000n;
      const mag = raw & 0x7fffffffffffffffn;
      const roundedMag = (mag + 0x2000n) & ~0x3fffn;
      this.view.setBigUint64(0, sign | roundedMag, true);
    }
    for (let i = 0; i < 8; i++) this.byte(this.view.getUint8(i));
    return this;
  }

  str(s: string | null | undefined): this {
    if (s == null) return this.byte(0xff);
    this.i32(s.length);
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      this.byte(code & 0xff);
      this.byte((code >>> 8) & 0xff);
    }
    return this;
  }

  f32Array(arr: Float32Array | null | undefined): this {
    if (!arr) return this.byte(0xfe);
    this.i32(arr.length);
    for (let i = 0; i < arr.length; i++) this.f32(arr[i]!);
    return this;
  }

  f64Array(arr: Float64Array | null | undefined): this {
    if (!arr) return this.byte(0xfe);
    this.i32(arr.length);
    for (let i = 0; i < arr.length; i++) this.f64(arr[i]!);
    return this;
  }

  hex(): string {
    return this.hash.toString(16).padStart(16, '0');
  }
}

function hashMacroNodes(h: BitHasher, mn: SpineMacroNodesView): void {
  h.i32(mn.count)
    .f64Array(mn.posX)
    .f64Array(mn.posY)
    .f64Array(mn.posZ)
    .f32Array(mn.fwdX)
    .f32Array(mn.fwdY)
    .f32Array(mn.fwdZ)
    .f32Array(mn.halfWidth)
    .bool(mn.useUpstreamExt)
    .bool(mn.useDownstreamExt)
    .i32(mn.upExtCount)
    .f64Array(mn.upExtX)
    .f64Array(mn.upExtY)
    .f64Array(mn.upExtZ)
    .f64(mn.upExtFwdX)
    .f64(mn.upExtFwdY)
    .f64(mn.upExtFwdZ)
    .f64(mn.upExtHalfWidth)
    .f64(mn.upBoundsMinX)
    .f64(mn.upBoundsMaxX)
    .f64(mn.upBoundsMinZ)
    .f64(mn.upBoundsMaxZ)
    .i32(mn.downExtCount)
    .f64Array(mn.downExtX)
    .f64Array(mn.downExtY)
    .f64Array(mn.downExtZ)
    .f64(mn.downExtFwdX)
    .f64(mn.downExtFwdY)
    .f64(mn.downExtFwdZ)
    .f64(mn.downExtHalfWidth)
    .f64(mn.downBoundsMinX)
    .f64(mn.downBoundsMaxX)
    .f64(mn.downBoundsMinZ)
    .f64(mn.downBoundsMaxZ);
}

function hashCorridor(h: BitHasher, c: SpineCorridorSideView): void {
  h.i32(c.sideSign)
    .i32(c.count)
    .f64Array(c.posX)
    .f64Array(c.posZ)
    .f32Array(c.radius)
    .f32Array(c.invRadiusSq)
    .f32Array(c.kernelWeight)
    .f32Array(c.ampMag)
    .f64(c.boundsMinX)
    .f64(c.boundsMaxX)
    .f64(c.boundsMinZ)
    .f64(c.boundsMaxZ);
}

function hashCrevasse(h: BitHasher, cc: SpineCrevasseCutoutView | undefined): void {
  if (!cc) {
    h.byte(0);
    return;
  }
  h.byte(1)
    .f64(cc.originX)
    .f64(cc.originY)
    .f64(cc.originZ)
    .f64(cc.fwdX)
    .f64(cc.fwdZ)
    .f64(cc.rightX)
    .f64(cc.rightZ)
    .f64(cc.pitchSlope)
    .f64(cc.halfSpanS)
    .f64(cc.pisteHalfWidth)
    .f64(cc.bridgeOffsetX)
    .f64(cc.jumpX)
    .f64(cc.lateralExtentM)
    .f64(cc.phaseA)
    .f64(cc.phaseB)
    .f64(cc.phaseC)
    .f64(cc.phaseD)
    .f64(cc.boundsMinX)
    .f64(cc.boundsMaxX)
    .f64(cc.boundsMinZ)
    .f64(cc.boundsMaxZ);
}

function hashSpine(spine: TrailSpine): string {
  const h = new BitHasher();
  h.f64(spine.boundsMinX)
    .f64(spine.boundsMaxX)
    .f64(spine.boundsMinZ)
    .f64(spine.boundsMaxZ)
    .f64(spine.maxHalfWidth)
    .f64(spine.maxHalfWidthSlope)
    .f64(spine.length)
    .f64(spine.skirtWidth)
    .str(spine.tightTurnMotif)
    .str(spine.pisteFeatureKind)
    .bool(spine.hasBankedBerms)
    .str(spine.rolledSideSpurTheme)
    .f64(spine.featureStartS)
    .f64(spine.featureEndS)
    .f64(spine.featureOffsetX)
    .str(spine.featureCrevasseCrossing)
    .str(spine.featureBridgeStyle)
    .str(spine.getRealizedMacroFeatureKind())
    .f64(spine.getHalfpipeEnvelopeRampM())
    .f64(spine.fork.seamWorldX)
    .f64(spine.fork.seamWorldY)
    .f64(spine.fork.seamWorldZ)
    .f64(spine.fork.seamYawRad);

  h.i32(spine.narrowPinches.length);
  for (const p of spine.narrowPinches) {
    h.f64(p.startS).f64(p.endS).f64(p.rampM).f64(p.targetHalfWidth);
  }
  if (spine.divider) {
    h.byte(1)
      .f64(spine.divider.startS)
      .f64(spine.divider.endS)
      .f64(spine.divider.maxHalfWidth)
      .f64(spine.divider.maxHeight)
      .str(spine.divider.leftLaneSurface)
      .str(spine.divider.rightLaneSurface);
  } else {
    h.byte(0);
  }

  const endPose = spine.getEndPose();
  h.f64(endPose.posX)
    .f64(endPose.posY)
    .f64(endPose.posZ)
    .f64(endPose.yawRad)
    .f64(endPose.pitchRad)
    .f64(endPose.halfWidth);

  const brows: number[] = [];
  spine.collectCrestBrows(brows);
  h.i32(brows.length);
  for (const b of brows) h.f64(b);

  h.f32Array(spine.polyS).f64Array(spine.polyX).f64Array(spine.polyY).f64Array(spine.polyZ);
  hashMacroNodes(h, spine.macroNodes);
  spine.setHasDownstreamChildren(true);
  hashMacroNodes(h, spine.macroNodes);
  spine.setHasDownstreamChildren(false);
  hashCorridor(h, spine.corridorLeft);
  hashCorridor(h, spine.corridorRight);
  hashCrevasse(h, spine.crevasseCutout);

  const frame = createSpineFrameOut();
  const proj = createSpineProjectionOut();
  const ph = createPisteHeightOut();
  const rp = createRibbonPointOut();
  const edgeOut = { s: 0, x: 0, distSq: 0 };
  const overlapOut = { parentS: 0, parentD: 0, parentHw: 0, spurHw: 0 };

  const sCount = 13;
  for (let i = 0; i < sCount; i++) {
    const s = (spine.length * i) / (sCount - 1);
    spine.sampleSpineFrame(s, frame);
    h.f64(frame.posX)
      .f64(frame.posY)
      .f64(frame.posZ)
      .f64(frame.forwardX)
      .f64(frame.forwardY)
      .f64(frame.forwardZ)
      .f64(frame.rightX)
      .f64(frame.rightY)
      .f64(frame.rightZ)
      .f64(frame.yawRad)
      .f64(frame.pitchRad)
      .f64(frame.bankRad)
      .f64(frame.curvature)
      .f64(frame.halfWidth)
      .f64(frame.dividerHalfWidth);

    h.f64(spine.sampleSpurReliefRamp(s));
    h.bool(spine.sampleOverlapInfo(s, overlapOut));
    h.f64(overlapOut.parentS).f64(overlapOut.parentD).f64(overlapOut.parentHw).f64(overlapOut.spurHw);

    const wx = frame.posX + frame.rightX * 4.75;
    const wz = frame.posZ + frame.rightZ * 4.75;
    spine.projectXZ(wx, wz, proj);
    h.f64(proj.s)
      .f64(proj.signedX)
      .f64(proj.longExt)
      .f64(proj.distSq)
      .f64(proj.spineX)
      .f64(proj.spineY)
      .f64(proj.spineZ)
      .f64(proj.forwardX)
      .f64(proj.forwardY)
      .f64(proj.forwardZ)
      .f64(proj.rightX)
      .f64(proj.rightZ)
      .f64(proj.pitchRad)
      .f64(proj.halfWidth)
      .f64(proj.dividerHalfWidth);

    spine.projectEdgeRangeXZ(wx, wz, 0, Math.max(0, spine.polyCount - 2), edgeOut);
    h.f64(edgeOut.s).f64(edgeOut.x).f64(edgeOut.distSq);

    const xOffsets = [-1.0, -0.55, 0, 0.32, 0.88, 1.15];
    for (const frac of xOffsets) {
      const x = frac * frame.halfWidth;
      spine.evaluatePisteHeight(s, x, ph);
      h.f64(ph.heightY)
        .f64(ph.dividerHalfWidth)
        .bool(ph.inDivider)
        .f64(ph.dividerMask)
        .f64(ph.surfacePisteMask)
        .bool(ph.inCutoutChasm)
        .f64(ph.cutoutChasmDepth);

      h.str(spine.evaluatePisteSurface(s, x));
      h.str(spine.evaluatePisteSurfaceWithWidths(s, x, frame.halfWidth, frame.dividerHalfWidth));
      h.f64(spine.evaluatePistePowderWeight(s, x, frame.halfWidth, frame.dividerHalfWidth));
      h.bool(spine.hasActiveBermAt(s, x, frame.curvature, frame.halfWidth));

      spine.evaluateSurfaceAtX(s, x, rp);
      h.f64(rp.posX)
        .f64(rp.posY)
        .f64(rp.posZ)
        .f64(rp.normalX)
        .f64(rp.normalY)
        .f64(rp.normalZ)
        .f64(rp.slopeDeg)
        .f64(rp.localHeight)
        .str(rp.surfaceType)
        .bool(rp.inPlayableCorridor)
        .bool(rp.inDivider)
        .bool(rp.isInnerForkSlope);
    }

    const u = (i / (sCount - 1)) * 2 - 1;
    h.f64(mapRibbonUtoX(u, frame.halfWidth + spine.skirtWidth));
    spine.evaluateRibbonPoint(s, u, rp);
    h.f64(rp.posX).f64(rp.posY).f64(rp.posZ).f64(rp.normalY).f64(rp.localHeight);
  }

  spine.rebaseOrigin(128, -42.5, -128);
  h.f64(spine.boundsMinX)
    .f64(spine.boundsMaxX)
    .f64(spine.boundsMinZ)
    .f64(spine.boundsMaxZ)
    .f64(spine.fork.seamWorldX)
    .f64(spine.fork.seamWorldY)
    .f64(spine.fork.seamWorldZ)
    .f64Array(spine.polyX)
    .f64Array(spine.polyY)
    .f64Array(spine.polyZ);
  hashMacroNodes(h, spine.macroNodes);
  hashCorridor(h, spine.corridorLeft);
  hashCorridor(h, spine.corridorRight);
  hashCrevasse(h, spine.crevasseCutout);

  spine.sampleSpineFrame(spine.length * 0.5, frame);
  spine.projectXZ(frame.posX + 2, frame.posZ - 3, proj);
  h.f64(frame.posX).f64(frame.posY).f64(frame.posZ).f64(proj.s).f64(proj.signedX).f64(proj.distSq);

  return h.hex();
}

function baseConfig(overrides: Partial<TrailSpineConfig> & Pick<TrailSpineConfig, 'id' | 'stage' | 'seed'>): TrailSpineConfig {
  return {
    length: 480,
    startPosX: 0,
    startPosY: 1200,
    startPosZ: 0,
    startYawRad: 0,
    startPitchRad: -0.25,
    startHalfWidth: 12,
    hasFork: false,
    leftStageId: null,
    rightStageId: null,
    isForkChild: false,
    forkSide: 'none',
    seamWorldX: 0,
    seamWorldY: 1200,
    seamWorldZ: 0,
    seamYawRad: 0,
    allowIslandDivider: false,
    ...overrides,
  };
}

function buildParityDigests(): {
  digests: Record<string, string>;
  motifsSeen: string[];
  pinchesFound: number;
} {
  const digests: Record<string, string> = {};
  const tightPinchStage = CAMPAIGN_STAGES.find(
    (s) => s.terrain.tightTurns !== undefined && s.terrain.narrowPinch !== undefined,
  );
  if (!tightPinchStage) {
    throw new Error('Expected a campaign stage with both tightTurns and narrowPinch');
  }

  const motifsSeen = new Set<string>();
  let pinchesFound = 0;

  // 1. Standard + tightTurns + narrowPinch + bankedBerm across multiple seeds
  for (const seed of [1001, 1002, 1003, 1004, 1007, 1011, 1015, 1019]) {
    const sp = new TrailSpine(
      baseConfig({
        id: seed,
        stage: tightPinchStage,
        seed,
        length: 560,
        stageTerrainFeature: { macro: { kind: 'none' }, bankedBerm: true },
      }),
    );
    motifsSeen.add(sp.tightTurnMotif);
    pinchesFound += sp.narrowPinches.length;
    digests[`tight_${seed}`] = hashSpine(sp);
  }

  // 2. Fork parent + left & right fork children with avoidSpines (twin + cousin repulsion + leadsToGoalStage)
  const treeCfg: CampaignTreeConfig = {
    levelNumber: 4,
    treeDepth: 2,
    startStageId: STAGE_POWDER_BOWL.id,
    allowedStageIds: [STAGE_POWDER_BOWL.id, STAGE_SUNNY_BLUE.id, STAGE_GRANITE_GORGE.id],
    modifiers: {
      extraHalfWidthM: 0,
      pitchScale: 1,
      obstacleSpacingScale: 1,
      creaturesEnabled: false,
    },
    isFinaleLevel: false,
  };
  const parent = new TrailSpine(
    baseConfig({
      id: 1,
      stage: STAGE_POWDER_BOWL,
      seed: 2001,
      length: 420,
      hasFork: true,
      leftStageId: STAGE_SUNNY_BLUE.id,
      rightStageId: STAGE_GRANITE_GORGE.id,
      branchCampaignTree: treeCfg,
      treeDepth: 1,
    }),
  );
  const seam = parent.getEndPose();
  const cousin = new TrailSpine(
    baseConfig({
      id: 4,
      stage: STAGE_GRANITE_GORGE,
      seed: 2004,
      length: 400,
      startPosX: seam.posX + 55,
      startPosY: seam.posY,
      startPosZ: seam.posZ,
      startYawRad: seam.yawRad + 0.15,
      startPitchRad: seam.pitchRad,
      startHalfWidth: seam.halfWidth,
    }),
  );
  const leftChild = new TrailSpine(
    baseConfig({
      id: 2,
      parentId: 1,
      stage: STAGE_SUNNY_BLUE,
      seed: 2002,
      length: 440,
      startPosX: seam.posX,
      startPosY: seam.posY,
      startPosZ: seam.posZ,
      startYawRad: seam.yawRad,
      startPitchRad: seam.pitchRad,
      startHalfWidth: seam.halfWidth,
      isForkChild: true,
      forkSide: 'left',
      seamWorldX: seam.posX,
      seamWorldY: seam.posY,
      seamWorldZ: seam.posZ,
      seamYawRad: seam.yawRad,
      hasUpstreamParent: true,
      avoidSpines: [cousin],
      maxBranchYawRad: 0.72,
      targetBranchYawRad: 0.35,
      bisectorYawRad: 0.0,
      branchCampaignTree: treeCfg,
      treeDepth: 2,
      stageTerrainFeature: { macro: { kind: 'islandDivider' }, bankedBerm: true },
    }),
  );
  const rightChild = new TrailSpine(
    baseConfig({
      id: 3,
      parentId: 1,
      stage: STAGE_GRANITE_GORGE,
      seed: 2003,
      length: 440,
      startPosX: seam.posX,
      startPosY: seam.posY,
      startPosZ: seam.posZ,
      startYawRad: seam.yawRad,
      startPitchRad: seam.pitchRad,
      startHalfWidth: seam.halfWidth,
      isForkChild: true,
      forkSide: 'right',
      seamWorldX: seam.posX,
      seamWorldY: seam.posY,
      seamWorldZ: seam.posZ,
      seamYawRad: seam.yawRad,
      hasUpstreamParent: true,
      avoidSpines: [leftChild, cousin],
      maxBranchYawRad: 0.92,
      targetBranchYawRad: -0.4,
      bisectorYawRad: 0.0,
      branchCampaignTree: treeCfg,
      treeDepth: 2,
      stageTerrainFeature: { macro: { kind: 'halfpipe' }, bankedBerm: false },
    }),
  );
  digests.fork_parent = hashSpine(parent);
  digests.fork_left_divider_berm = hashSpine(leftChild);
  digests.fork_right_halfpipe_avoid = hashSpine(rightChild);

  // 3. Halfpipe helper math
  const hpSpine = new TrailSpine(
    baseConfig({
      id: 10,
      stage: STAGE_SUNNY_BLUE,
      seed: 3001,
      length: 400,
      stageTerrainFeature: { macro: { kind: 'halfpipe' }, bankedBerm: false },
    }),
  );
  const hpHash = new BitHasher();
  const framing = computeHalfpipeFraming(13.5);
  const cadence = computeHalfpipeCadence(hpSpine.featureStartS, hpSpine.featureEndS, hpSpine.getHalfpipeEnvelopeRampM(), false);
  const weave = computeHalfpipeWeavePath(hpSpine);
  hpHash
    .f64(framing.floorHalfW)
    .f64(framing.pipeOuterX)
    .f64(framing.wallRun)
    .f64(framing.hWall)
    .f64(framing.copingInnerX)
    .f64(framing.copingOuterX)
    .i32(cadence.stationCount)
    .f64(cadence.firstStationS)
    .f64(cadence.stationStepS)
    .f64(weave.startS)
    .f64(weave.endS)
    .f64(weave.fullStartS)
    .f64(weave.fullEndS)
    .f64(weave.halfPeriodM)
    .f64(weave.quarterPeriodM)
    .f64(weave.firstStationS)
    .f64(weave.phaseOriginS)
    .i32(weave.startSign)
    .bool(weave.startsOnWall)
    .f64(weave.amplitudeFrac);
  for (let i = 0; i < 6; i++) {
    hpHash.f64(evaluateHalfpipeWeaveX(weave, weave.startS + i * 21.5, 12.2));
    hpHash.i32(getHalfpipeWeaveStationLane(weave, i));
  }
  digests.halfpipe_helpers = hpHash.hex();
  digests.halfpipe_spine = hashSpine(hpSpine);

  // 4. Crevasse bridge & jump + chasm corridor stages + terrain experiments
  digests.crevasse_bridge = hashSpine(
    new TrailSpine(
      baseConfig({
        id: 20,
        stage: STAGE_ICY_BLACK,
        seed: 4001,
        length: 440,
        stageTerrainFeature: {
          macro: {
            kind: 'crevasse',
            crossing: 'bridge',
            bridgeStyle: 'suspension',
            startS: 120,
            endS: 152,
            offsetFrac: -0.4,
          },
          bankedBerm: false,
        },
      }),
    ),
  );
  digests.crevasse_jump = hashSpine(
    new TrailSpine(
      baseConfig({
        id: 21,
        stage: STAGE_BLIZZARD_RIDGE,
        seed: 4002,
        length: 440,
        stageTerrainFeature: {
          macro: {
            kind: 'crevasse',
            crossing: 'jump',
            bridgeStyle: 'arch',
            startS: 130,
            endS: 162,
            offsetFrac: 0.35,
          },
          bankedBerm: true,
        },
      }),
    ),
  );
  digests.exp_banked_berm = hashSpine(
    new TrailSpine(
      baseConfig({
        id: 22,
        stage: STAGE_SUNNY_BLUE,
        seed: 4003,
        length: 380,
        terrainExperiment: { kind: 'bankedBerm', forceCurveK: 0.008 },
      }),
    ),
  );
  digests.exp_terraced_cliffs = hashSpine(
    new TrailSpine(
      baseConfig({
        id: 23,
        stage: STAGE_GRANITE_GORGE,
        seed: 4004,
        length: 380,
        allowIslandDivider: true,
        terrainExperiment: { kind: 'terracedCliffs' },
      }),
    ),
  );
  digests.exp_root_crevasse = hashSpine(
    new TrailSpine(
      baseConfig({
        id: 24,
        stage: STAGE_ICY_BLACK,
        seed: 4005,
        length: 380,
        terrainExperiment: { kind: 'crevasse', crossing: 'bridge', bridgeStyle: 'arch' },
      }),
    ),
  );

  // 5. Special segments: level entry + goal stage
  digests.level_entry = hashSpine(
    new TrailSpine(
      baseConfig({
        id: 30,
        stage: STAGE_POWDER_BOWL,
        seed: 5001,
        length: 320,
        isLevelEntry: true,
        branchCampaignTree: treeCfg,
      }),
    ),
  );
  digests.goal_stage = hashSpine(
    new TrailSpine(
      baseConfig({
        id: 31,
        stage: STAGE_GOAL_BASIN,
        seed: 5002,
        length: 260,
        isGoalStage: true,
        isFinaleGoalStage: true,
      }),
    ),
  );

  // 6. Convergent side spurs (treeHalfpipe + powderGully) & attached berm damping
  const spurParent = new TrailSpine(
    baseConfig({
      id: 40,
      stage: STAGE_SUNNY_BLUE,
      seed: 6001,
      length: 520,
      stageTerrainFeature: { macro: { kind: 'none' }, bankedBerm: true },
    }),
  );
  spurParent.setAttachedSpurBermDamp(70, 350, 1);

  for (const theme of ['treeHalfpipe', 'powderGully'] as const) {
    const sideSign: -1 | 1 = theme === 'treeHalfpipe' ? 1 : -1;
    const poly = createConvergentSideSpurPolyline({
      parent: spurParent,
      parentStartS: 70,
      parentEndS: 350,
      sideSign,
      spurHalfWidth: 8.5,
      spurSkirtWidth: 7.0,
      spurTheme: theme,
    });
    if (!poly) throw new Error(`Expected valid side spur polyline for ${theme}`);
    const spurFrame = createSpineFrameOut();
    spurParent.sampleSpineFrame(70, spurFrame);
    const spurSpine = new TrailSpine(
      baseConfig({
        id: theme === 'treeHalfpipe' ? 41 : 42,
        parentId: 40,
        stage: STAGE_SUNNY_BLUE,
        seed: theme === 'treeHalfpipe' ? 6002 : 6003,
        length: poly.length,
        startPosX: spurFrame.posX,
        startPosY: spurFrame.posY,
        startPosZ: spurFrame.posZ,
        startYawRad: spurFrame.yawRad,
        startPitchRad: spurFrame.pitchRad,
        startHalfWidth: spurFrame.halfWidth,
        customPolyline: poly,
        isSideSpur: true,
        sideSpurSideSign: sideSign,
        spurTheme: theme,
        parentStartS: 70,
        parentEndS: 350,
      }),
    );

    const sh = new BitHasher();
    const peel = findSpurPeelOffRange(spurSpine);
    const sep = findSpurSeparatedRange(spurSpine, 1.5);
    const sw = computeSideSpurWeavePath(spurSpine);
    sh.f64(peel.entryPeelS)
      .f64(peel.entryPeelParentS)
      .f64(peel.entryPeelParentHw)
      .f64(peel.exitRejoinS)
      .f64(peel.exitRejoinParentS)
      .f64(peel.exitRejoinParentHw)
      .f64(sep.startS)
      .f64(sep.endS)
      .bool(sep.valid)
      .f64(sw.startS)
      .f64(sw.endS)
      .f64(sw.halfPeriodM)
      .f64(sw.phaseOriginS)
      .i32(sw.startSign)
      .f64(sw.amplitudeFrac);
    for (let i = 0; i < 6; i++) {
      sh.f64(evaluateSideSpurWeaveX(sw, sw.startS + i * 24, 8.5, theme === 'treeHalfpipe'));
      sh.i32(getSideSpurWeaveStationLane(sw, i));
    }
    digests[`spur_helpers_${theme}`] = sh.hex();
    digests[`spur_spine_${theme}`] = hashSpine(spurSpine);
  }
  digests.spur_parent_damped = hashSpine(spurParent);

  return { digests, motifsSeen: [...motifsSeen].sort(), pinchesFound };
}

// Baseline reflects cubic Hermite C1 lutPosY interpolation via precomputed lutSinPitch.
const EXPECTED_DIGESTS: Readonly<Record<string, string>> = {
  crevasse_bridge: 'e06ff286ae2ccba0',
  crevasse_jump: 'bb0b3f70dbb57ce1',
  exp_banked_berm: '6928661a723f9491',
  exp_root_crevasse: 'c8d689afcad5b860',
  exp_terraced_cliffs: 'bb5b7158a3a515a5',
  fork_left_divider_berm: 'e8d3f770d4686646',
  fork_parent: '1c0c5a092f978d16',
  fork_right_halfpipe_avoid: '84ec5c49aa296910',
  goal_stage: '00819b6abd0fc293',
  halfpipe_helpers: '865fe625da601061',
  halfpipe_spine: 'c804c0df58c49514',
  level_entry: '4702b45efb42bf08',
  spur_helpers_powderGully: 'a033cbd5fe1d1695',
  spur_helpers_treeHalfpipe: '96701777c8ad04da',
  spur_parent_damped: '9a64c31bcd5fbd92',
  spur_spine_powderGully: '373513aedbd6f58d',
  spur_spine_treeHalfpipe: 'aac311709d6e847e',
  tight_1001: '32c5150be2220deb',
  tight_1002: '926fdf849157c21b',
  tight_1003: 'b6d06a1e8c5585ce',
  tight_1004: '63d5b44786676bbb',
  tight_1007: '0fe028420394e79d',
  tight_1011: '8c8061f04ae02e0c',
  tight_1015: '07652d0af7920a7b',
  tight_1019: '6fa187a12420fe50',
};

describe('TrailSpine IEEE-754 bit-identity parity', () => {
  it('matches pre-refactor bit-exact hashes across spines, helpers, and rebase', () => {
    const { digests, motifsSeen, pinchesFound } = buildParityDigests();
    expect(pinchesFound).toBeGreaterThan(0);
    expect(motifsSeen.length).toBeGreaterThanOrEqual(3);
    expect(digests).toEqual(EXPECTED_DIGESTS);
  });
});
