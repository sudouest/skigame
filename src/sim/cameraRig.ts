import {
  BRIDGE_PORTAL_CLEARANCE_SPECS,
  CAMERA_CANOPY_CLEARANCE_SPECS,
  CAMERA_HAZARD_CLEARANCE_SPECS,
  CAMERA_STRUCTURE_CLEARANCE_SPECS,
  computeGateCameraClearHeightM,
  computeGateHalfSpanM,
  GATE_CLEARANCE_SPECS,
  resolveHazardCameraEnvelope,
} from '../content/cameraClearance';
import { getHazardDef } from '../content/hazards';
import {
  CAMERA_FRAMING_TUNING,
  PORTRAIT_FOV_TUNING,
  resolveActiveCameraFraming,
  type CameraFramingTuning,
} from '../content/visibilityTuning';
import { clamp, damp, lerp, lerpAngle, smoothstep } from '../core/math';
import {
  createDeckSurfaceOut,
  createSurfaceSample,
  createYawPitchLocalOut,
  evaluateDeckSurfaceAt,
  hasBridgePortals,
  projectPointIntoYawPitchFrame,
  type AirliftState,
  type CameraPose,
  type DeckSurfaceOut,
  type HazardPoolView,
  type RideableDeckPoolView,
  type SegmentLandmarkRequirement,
  type SkierPose,
  type StructurePoolView,
  type SurfaceQueryView,
  type SurfaceSample,
  type TerrainSegmentView,
  type TrailWindowView,
} from './contracts';

const CAMERA_STRUCTURE_SOFT_MARGIN_M = CAMERA_STRUCTURE_CLEARANCE_SPECS.softHorizMarginM;
const CAMERA_STRUCTURE_SOFT_TOP_MARGIN_M = CAMERA_STRUCTURE_CLEARANCE_SPECS.softTopMarginM;
const CAMERA_STRUCTURE_HARD_MARGIN_M = CAMERA_STRUCTURE_CLEARANCE_SPECS.hardHorizMarginM;
const CAMERA_STRUCTURE_HARD_TOP_MARGIN_M = CAMERA_STRUCTURE_CLEARANCE_SPECS.hardTopMarginM;
const CAMERA_STRUCTURE_FACE_HYSTERESIS_M = CAMERA_STRUCTURE_CLEARANCE_SPECS.faceHysteresisM;
const CAMERA_STRUCTURE_MATCH_EPS_M = CAMERA_STRUCTURE_CLEARANCE_SPECS.matchEpsM;

const CAMERA_MAX_OBSTACLE_LIFT_M = 7.0;
const CAMERA_ANTICIPATE_AHEAD_M = 3.5;
const CAMERA_SKIER_HEAD_OFFSET_M = 1.55;
const CAMERA_CANOPY_TOP_OFFSET_M = CAMERA_CANOPY_CLEARANCE_SPECS.canopyTopOffsetM;
const CAMERA_OFF_PISTE_NORMAL_MIN = CAMERA_CANOPY_CLEARANCE_SPECS.offPisteMinNormalY;
const CAMERA_OBSTACLE_LOOK_PITCH_RATIO = 0.28;
const CAMERA_SKIER_FEET_MARGIN_M = 0.15;
const CAMERA_SKIER_TOP_HEIGHT_M = 1.85;
const CAMERA_MAX_FEET_BOTTOM_NDC = 0.68; // keeps feet >= 16% above bottom edge at min 52 deg vFOV
const CAMERA_MAX_HEAD_TOP_NDC = 0.62; // keeps head below top HUD bar
const CAMERA_MAX_PITCH_RAD = 1.35;

interface CameraPushHysteresis {
  face: number;
  structX: number;
  structZ: number;
}

const _camPushScratch = { x: 0, y: 0, z: 0 };
const _camSurfScratch = createSurfaceSample();
const _hazardEnvScratch = { radius: 0, height: 0, topMarginM: 0 };
const _portalProjScratch = createYawPitchLocalOut();
const _gateCeilingScratch = {
  clampedY: 0,
  clearY: Number.POSITIVE_INFINITY,
  weight: 0,
};

function isOverheadClearanceLandmark(lm: SegmentLandmarkRequirement): boolean {
  return (
    lm.kind === 'forkArch' ||
    (lm.overheadClearanceY !== undefined && Number.isFinite(lm.overheadClearanceY))
  );
}

function computeGateHalfSpan(lm: SegmentLandmarkRequirement): number {
  if (lm.gateHalfWidth !== undefined && Number.isFinite(lm.gateHalfWidth)) {
    return computeGateHalfSpanM(lm.gateHalfWidth);
  }
  return lm.kind === 'forkArch'
    ? GATE_CLEARANCE_SPECS.defaultHalfSpanM
    : Math.max(lm.clearanceRadius, 4.0);
}

function computeGateClearY(lm: SegmentLandmarkRequirement, halfSpan: number): number {
  if (lm.overheadClearanceY !== undefined && Number.isFinite(lm.overheadClearanceY)) {
    return lm.worldY + lm.overheadClearanceY;
  }
  return lm.worldY + computeGateCameraClearHeightM(halfSpan);
}

function getTrailWindowSlot(
  trailWindow: TrailWindowView,
  slotIdx: number,
): TerrainSegmentView | null {
  switch (slotIdx) {
    case 0:
      return trailWindow.prev;
    case 1:
      return trailWindow.curr;
    case 2:
      return trailWindow.nextLeft;
    case 3:
      return trailWindow.nextCenter;
    case 4:
      return trailWindow.nextRight;
    default:
      return null;
  }
}

function computeTargetObstacleLiftM(
  skierX: number,
  skierZ: number,
  anchorSkierY: number,
  camX: number,
  camZ: number,
  baseDesiredCamY: number,
  desiredCamGroundY: number,
  surface: SurfaceSample,
  surfaceQuery: SurfaceQueryView | undefined,
  structures: StructurePoolView | undefined,
  hazards: HazardPoolView | undefined,
  trailWindow: TrailWindowView | undefined,
  skierOnDeck = false,
  decks?: RideableDeckPoolView,
  deckScratch?: DeckSurfaceOut,
): number {
  const toCamX = camX - skierX;
  const toCamZ = camZ - skierZ;
  const camDist = Math.hypot(toCamX, toCamZ);
  if (camDist < 1e-3) return 0;

  const rayX = toCamX / camDist;
  const rayZ = toCamZ / camDist;
  const skierHeadY = anchorSkierY + CAMERA_SKIER_HEAD_OFFSET_M;
  const safeCamDist = Math.max(2.0, camDist);
  let maxLift = 0;

  if (structures && structures.count > 0) {
    for (let i = 0; i < structures.count; i++) {
      if (structures.cameraLiftFlags[i] === 0) continue;
      const relX = structures.posX[i]! - skierX;
      const relZ = structures.posZ[i]! - skierZ;
      const proj = relX * rayX + relZ * rayZ;
      if (proj < -CAMERA_ANTICIPATE_AHEAD_M || proj > camDist + 3.0) continue;

      const effRadius =
        structures.boundingRadius[i]! + CAMERA_STRUCTURE_CLEARANCE_SPECS.sightlineRadiusPadM;
      const perpDist = Math.abs(relX * rayZ - relZ * rayX);
      if (perpDist >= effRadius + 2.4) continue;

      const latW = 1 - smoothstep(effRadius, effRadius + 2.4, perpDist);
      const alongW =
        smoothstep(-CAMERA_ANTICIPATE_AHEAD_M, 0.5, proj) *
        (1 - smoothstep(camDist + 0.5, camDist + 3.0, proj));
      const weight = latW * alongW;
      if (weight <= 1e-4) continue;

      const topY =
        structures.posY[i]! +
        structures.height[i]! +
        CAMERA_STRUCTURE_CLEARANCE_SPECS.liftTopMarginM;
      const tEff = clamp(proj / safeCamDist, 0.52, 1.0);
      const reqCamY = Math.max(topY, skierHeadY + (topY - skierHeadY) / tEff);
      const lift = Math.max(0, reqCamY - baseDesiredCamY) * weight;
      if (lift > maxLift) maxLift = lift;
    }
  }

  if (hazards && hazards.count > 0) {
    for (let i = 0; i < hazards.count; i++) {
      const h = hazards.height[i]!;
      if (h < CAMERA_HAZARD_CLEARANCE_SPECS.minLiftHeightM) continue;

      const relX = hazards.posX[i]! - skierX;
      const relZ = hazards.posZ[i]! - skierZ;
      const proj = relX * rayX + relZ * rayZ;
      if (proj < -CAMERA_ANTICIPATE_AHEAD_M || proj > camDist + 3.0) continue;

      const env = resolveHazardCameraEnvelope(
        getHazardDef(hazards.defIds[i]!),
        hazards.radius[i]!,
        h,
        hazards.scale[i]!,
        _hazardEnvScratch,
      );
      const effR = env.radius;
      const perpDist = Math.abs(relX * rayZ - relZ * rayX);
      if (perpDist >= effR + 2.2) continue;

      const latW = 1 - smoothstep(effR, effR + 2.2, perpDist);
      const alongW =
        smoothstep(-CAMERA_ANTICIPATE_AHEAD_M, 0.5, proj) *
        (1 - smoothstep(camDist + 0.5, camDist + 3.0, proj));
      const weight = latW * alongW;
      if (weight <= 1e-4) continue;

      const topY = hazards.posY[i]! + env.height + env.topMarginM;
      const tEff = clamp(proj / safeCamDist, 0.54, 1.0);
      const reqCamY = Math.max(topY, skierHeadY + (topY - skierHeadY) / tEff);
      const lift = Math.max(0, reqCamY - baseDesiredCamY) * weight;
      if (lift > maxLift) maxLift = lift;
    }
  }

  const ignoreSkierOffPiste = skierOnDeck || surface.inChasmZone;
  let minPisteWeight = ignoreSkierOffPiste ? 1 : surface.pisteWeight;
  let minNormalY = ignoreSkierOffPiste ? 1 : surface.valid ? surface.normalY : 1;
  let midGroundY = desiredCamGroundY;
  // Avoid false off-piste canopy lift from the PISTE_LONG_HANDOFF_M upstream fade behind s = 0
  // on any start segment (campaign level-entry or endless) where trailWindow.prev is null while on-piste.
  const skipUpstreamStartProbe =
    trailWindow !== undefined &&
    trailWindow.prev === null &&
    surface.s < 14 &&
    surface.pisteWeight > 0.5;
  if (surfaceQuery && !skipUpstreamStartProbe) {
    const midX = (skierX + camX) * 0.5;
    const midZ = (skierZ + camZ) * 0.5;
    _camSurfScratch.pisteWeight = 1;
    _camSurfScratch.normalY = 1;
    _camSurfScratch.inChasmZone = false;
    _camSurfScratch.valid = false;
    surfaceQuery.sampleSurface(midX, midZ, surface.segmentId, surface.s, _camSurfScratch);
    const midOnDeck =
      decks !== undefined &&
      decks.count > 0 &&
      deckScratch !== undefined &&
      evaluateDeckSurfaceAt(midX, midZ, Number.NaN, decks, deckScratch, 1.8);
    if (!_camSurfScratch.inChasmZone && !midOnDeck) {
      if (_camSurfScratch.pisteWeight < minPisteWeight) {
        minPisteWeight = _camSurfScratch.pisteWeight;
      }
      if (_camSurfScratch.valid && _camSurfScratch.normalY < minNormalY) {
        minNormalY = _camSurfScratch.normalY;
      }
    }
    midGroundY = _camSurfScratch.valid
      ? _camSurfScratch.groundY
      : surfaceQuery.evaluateHeight(midX, midZ);
    if (midOnDeck && deckScratch !== undefined) {
      midGroundY = Math.max(midGroundY, deckScratch.heightY);
    }

    _camSurfScratch.pisteWeight = 1;
    _camSurfScratch.normalY = 1;
    _camSurfScratch.inChasmZone = false;
    _camSurfScratch.valid = false;
    surfaceQuery.sampleSurface(camX, camZ, surface.segmentId, surface.s, _camSurfScratch);
    const camOnDeck =
      decks !== undefined &&
      decks.count > 0 &&
      deckScratch !== undefined &&
      evaluateDeckSurfaceAt(camX, camZ, Number.NaN, decks, deckScratch, 1.8);
    if (!_camSurfScratch.inChasmZone && !camOnDeck) {
      if (_camSurfScratch.pisteWeight < minPisteWeight) {
        minPisteWeight = _camSurfScratch.pisteWeight;
      }
      if (_camSurfScratch.valid && _camSurfScratch.normalY < minNormalY) {
        minNormalY = _camSurfScratch.normalY;
      }
    }
  }

  const offPisteFactor = smoothstep(
    CAMERA_CANOPY_CLEARANCE_SPECS.offPisteRampStartWeight,
    CAMERA_CANOPY_CLEARANCE_SPECS.offPisteRampEndWeight,
    minPisteWeight,
  );
  if (offPisteFactor > 0.001 && minNormalY >= CAMERA_OFF_PISTE_NORMAL_MIN) {
    const canopyTopY = Math.max(desiredCamGroundY, midGroundY) + CAMERA_CANOPY_TOP_OFFSET_M;
    const canopyLift = Math.max(0, canopyTopY - baseDesiredCamY) * offPisteFactor;
    if (canopyLift > maxLift) maxLift = canopyLift;
  }

  return clamp(maxLift, 0, CAMERA_MAX_OBSTACLE_LIFT_M);
}

function computeTargetGateDuckM(
  camX: number,
  camY: number,
  camZ: number,
  trailWindow: TrailWindowView | undefined,
  decks?: RideableDeckPoolView,
): number {
  let maxDuck = 0;

  if (trailWindow) {
    for (let slotIdx = 0; slotIdx < 5; slotIdx++) {
      const seg = getTrailWindowSlot(trailWindow, slotIdx);
      if (!seg) continue;
      const landmarks = seg.landmarks;
      for (let i = 0; i < landmarks.length; i++) {
        const lm = landmarks[i]!;
        if (!isOverheadClearanceLandmark(lm)) continue;

        const dx = camX - lm.worldX;
        const dz = camZ - lm.worldZ;
        const cosY = Math.cos(lm.yawRad);
        const sinY = Math.sin(lm.yawRad);
        const camRight = dx * cosY - dz * sinY;
        const camFwd = -dx * sinY - dz * cosY;
        if (camFwd <= -28.0 || camFwd >= 8.0) continue;

        const halfSpan = computeGateHalfSpan(lm);
        if (Math.abs(camRight) >= halfSpan + 2.5) continue;

        const latW = 1 - smoothstep(halfSpan + 0.5, halfSpan + 2.5, Math.abs(camRight));
        const bodyW =
          smoothstep(-28.0, -6.5, camFwd) * (1 - smoothstep(2.2, 8.0, camFwd));
        const gateClearY = computeGateClearY(lm, halfSpan);
        const duck = Math.max(0, camY - gateClearY) * latW * bodyW;
        if (duck > maxDuck) maxDuck = duck;
      }
    }
  }

  if (decks && decks.count > 0) {
    const lintelYLocal = BRIDGE_PORTAL_CLEARANCE_SPECS.lintelUndersideY;
    const headroomM = lintelYLocal - BRIDGE_PORTAL_CLEARANCE_SPECS.cameraClearY;
    for (let i = 0; i < decks.count; i++) {
      if (!hasBridgePortals(decks.defIds[i]!)) continue;
      const ox = decks.posX[i]!;
      const oy = decks.posY[i]!;
      const oz = decks.posZ[i]!;
      const hl = decks.length[i]! * 0.5;
      const maxR = hl + 20.0;
      const dx = camX - ox;
      const dz = camZ - oz;
      if (dx * dx + dz * dz > maxR * maxR) continue;
      if (
        !projectPointIntoYawPitchFrame(
          camX,
          camZ,
          ox,
          oy,
          oz,
          decks.yawRad[i]!,
          decks.pitchRad[i]!,
          _portalProjScratch,
        )
      ) {
        continue;
      }
      const portalZ = Math.max(0, hl - BRIDGE_PORTAL_CLEARANCE_SPECS.portalZOffsetFromEndM);
      const halfSpan = decks.width[i]! * 0.5 + 1.25;
      const absRight = Math.abs(_portalProjScratch.localX);
      if (absRight >= halfSpan + 2.2) continue;
      const latW = 1 - smoothstep(halfSpan, halfSpan + 2.2, absRight);
      for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
        const pz = sideIdx === 0 ? portalZ : -portalZ;
        const lintelZHoriz =
          pz * _portalProjScratch.cosP + lintelYLocal * _portalProjScratch.sinP;
        const camFwd = lintelZHoriz - _portalProjScratch.zHoriz;
        if (camFwd <= -24.0 || camFwd >= 8.0) continue;
        const lintelWorldY =
          oy + lintelYLocal * _portalProjScratch.cosP - pz * _portalProjScratch.sinP;
        const portalClearY = lintelWorldY - headroomM;
        const bodyW =
          smoothstep(-24.0, -5.0, camFwd) * (1 - smoothstep(2.8, 8.0, camFwd));
        const duck = Math.max(0, camY - portalClearY) * latW * bodyW;
        if (duck > maxDuck) maxDuck = duck;
      }
    }
  }

  return maxDuck;
}

function evaluateSmoothGateCeiling(
  camX: number,
  camY: number,
  camZ: number,
  trailWindow: TrailWindowView | undefined,
  decks: RideableDeckPoolView | undefined,
  out: { clampedY: number; clearY: number; weight: number },
): void {
  out.clampedY = camY;
  out.clearY = Number.POSITIVE_INFINITY;
  out.weight = 0;

  if (trailWindow) {
    for (let slotIdx = 0; slotIdx < 5; slotIdx++) {
      const seg = getTrailWindowSlot(trailWindow, slotIdx);
      if (!seg) continue;
      const landmarks = seg.landmarks;
      for (let i = 0; i < landmarks.length; i++) {
        const lm = landmarks[i]!;
        if (!isOverheadClearanceLandmark(lm)) continue;

        const dx = camX - lm.worldX;
        const dz = camZ - lm.worldZ;
        const cosY = Math.cos(lm.yawRad);
        const sinY = Math.sin(lm.yawRad);
        const camRight = dx * cosY - dz * sinY;
        const camFwd = -dx * sinY - dz * cosY;
        if (camFwd <= -15.0 || camFwd >= 7.5) continue;

        const halfSpan = computeGateHalfSpan(lm);
        if (Math.abs(camRight) >= halfSpan + 2.4) continue;

        const fwdW =
          smoothstep(-15.0, -2.2, camFwd) * (1 - smoothstep(2.2, 7.5, camFwd));
        const latW = 1 - smoothstep(halfSpan + 0.4, halfSpan + 2.4, Math.abs(camRight));
        const w = fwdW * latW;
        if (w <= 1e-4) continue;

        const gateClearY = computeGateClearY(lm, halfSpan);
        const candClampedY = camY > gateClearY ? lerp(camY, gateClearY, w) : camY;
        if (candClampedY < out.clampedY) {
          out.clampedY = candClampedY;
        }
        if (w > out.weight) out.weight = w;
        if (gateClearY < out.clearY) out.clearY = gateClearY;
      }
    }
  }

  if (decks && decks.count > 0) {
    const lintelYLocal = BRIDGE_PORTAL_CLEARANCE_SPECS.lintelUndersideY;
    const headroomM = lintelYLocal - BRIDGE_PORTAL_CLEARANCE_SPECS.cameraClearY;
    for (let i = 0; i < decks.count; i++) {
      if (!hasBridgePortals(decks.defIds[i]!)) continue;
      const ox = decks.posX[i]!;
      const oy = decks.posY[i]!;
      const oz = decks.posZ[i]!;
      const hl = decks.length[i]! * 0.5;
      const maxR = hl + 20.0;
      const dx = camX - ox;
      const dz = camZ - oz;
      if (dx * dx + dz * dz > maxR * maxR) continue;
      if (
        !projectPointIntoYawPitchFrame(
          camX,
          camZ,
          ox,
          oy,
          oz,
          decks.yawRad[i]!,
          decks.pitchRad[i]!,
          _portalProjScratch,
        )
      ) {
        continue;
      }
      const portalZ = Math.max(0, hl - BRIDGE_PORTAL_CLEARANCE_SPECS.portalZOffsetFromEndM);
      const halfSpan = decks.width[i]! * 0.5 + 1.25;
      const absRight = Math.abs(_portalProjScratch.localX);
      if (absRight >= halfSpan + 2.3) continue;
      const latW = 1 - smoothstep(halfSpan + 0.5, halfSpan + 2.3, absRight);
      for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
        const pz = sideIdx === 0 ? portalZ : -portalZ;
        const lintelZHoriz =
          pz * _portalProjScratch.cosP + lintelYLocal * _portalProjScratch.sinP;
        const camFwd = lintelZHoriz - _portalProjScratch.zHoriz;
        if (camFwd <= -15.0 || camFwd >= 7.5) continue;
        const fwdW =
          smoothstep(-15.0, -2.8, camFwd) * (1 - smoothstep(2.8, 7.5, camFwd));
        const w = fwdW * latW;
        if (w <= 1e-4) continue;

        const lintelWorldY =
          oy + lintelYLocal * _portalProjScratch.cosP - pz * _portalProjScratch.sinP;
        const portalClearY = lintelWorldY - headroomM;
        const candClampedY = camY > portalClearY ? lerp(camY, portalClearY, w) : camY;
        if (candClampedY < out.clampedY) {
          out.clampedY = candClampedY;
        }
        if (w > out.weight) out.weight = w;
        if (portalClearY < out.clearY) out.clearY = portalClearY;
      }
    }
  }
}

function computeTargetFrontFaceBlend(
  skierOnDeck: boolean,
  surfaceValid: boolean,
  inChasmZone: boolean,
  baseNy: number,
  airClearance: number,
): number {
  if (skierOnDeck) return 1;
  if (!surfaceValid || inChasmZone || baseNy < 0.20) return 0;
  const nyW = smoothstep(0.58, 0.74, baseNy);
  const airW = 1 - smoothstep(0.25, 1.10, airClearance);
  return nyW * airW;
}

function computeBlendedMinFrontFaceY(
  ffAnchorY: number,
  minGroundY: number,
  camDx: number,
  camDz: number,
  surface: SurfaceSample,
  ffNx: number,
  ffNy: number,
  ffNz: number,
  ffBlend: number,
  skierOnDeck: boolean,
): number {
  if (ffBlend <= 1e-4 || ffNy < 0.20) {
    return Number.NEGATIVE_INFINITY;
  }
  const rawY = computeMinFrontFaceY(ffAnchorY, camDx, camDz, surface, ffNx, ffNy, ffNz);
  const cappedRawY =
    !skierOnDeck && Number.isFinite(minGroundY) ? Math.min(rawY, minGroundY + 7.5) : rawY;
  return Number.isFinite(minGroundY)
    ? lerp(minGroundY, Math.max(minGroundY, cappedRawY), ffBlend)
    : rawY;
}

function computeEffectiveMinFrontFaceY(
  anchorSkierY: number,
  baseGroundY: number,
  camDx: number,
  camDz: number,
  skier: SkierPose,
  surface: SurfaceSample,
  skierOnDeck: boolean,
  baseNx: number,
  baseNy: number,
  baseNz: number,
): number {
  if (!(surface.valid || skierOnDeck) || baseNy < 0.20) {
    return Number.NEGATIVE_INFINITY;
  }
  const airClearance = Math.max(0, skier.posY - baseGroundY);
  if (!skierOnDeck && (!skier.grounded || airClearance > 0.5)) {
    if (airClearance > 0.5 && (surface.inChasmZone || baseNy < 0.55)) {
      return Number.NEGATIVE_INFINITY;
    }
    return computeMinFrontFaceY(baseGroundY, camDx, camDz, surface, baseNx, baseNy, baseNz);
  }
  return computeMinFrontFaceY(anchorSkierY, camDx, camDz, surface, baseNx, baseNy, baseNz);
}

function clampCameraHeightForTerrain(
  pos: { x: number; y: number; z: number },
  anchorSkierY: number,
  skier: SkierPose,
  surface: SurfaceSample,
  surfaceQuery: SurfaceQueryView | undefined,
  minGroundClearance: number,
  decks?: RideableDeckPoolView,
  deckScratch?: DeckSurfaceOut,
  skierOnDeck = false,
  baseGroundY = surface.groundY,
  baseNx = surface.normalX,
  baseNy = surface.normalY,
  baseNz = surface.normalZ,
): void {
  if (surfaceQuery) {
    let groundY = surfaceQuery.evaluateHeight(pos.x, pos.z);
    if (
      decks &&
      decks.count > 0 &&
      deckScratch &&
      evaluateDeckSurfaceAt(pos.x, pos.z, Number.NaN, decks, deckScratch, 1.8)
    ) {
      groundY = Math.max(groundY, deckScratch.heightY);
    }
    const minGroundY = groundY + minGroundClearance;
    if (pos.y < minGroundY) {
      pos.y = minGroundY;
    }
  }
  const minFrontFaceY = computeEffectiveMinFrontFaceY(
    anchorSkierY,
    baseGroundY,
    pos.x - skier.posX,
    pos.z - skier.posZ,
    skier,
    surface,
    skierOnDeck,
    baseNx,
    baseNy,
    baseNz,
  );
  if (pos.y < minFrontFaceY) {
    pos.y = minFrontFaceY;
  }
}

/**
 * Resolves camera overlap against solid structure OBBs (cabins/buildings) with zero allocations.
 * Uses smooth continuous skier-side bias and optional roof/side face hysteresis; never pushes downward.
 */
function resolveCameraStructurePushOut(
  pos: { x: number; y: number; z: number },
  skierX: number,
  skierZ: number,
  structures: StructurePoolView,
  horizMargin: number,
  topMargin: number,
  hysteresis?: CameraPushHysteresis,
): boolean {
  if (structures.count <= 0) {
    if (hysteresis) hysteresis.face = -1;
    return false;
  }
  let movedAny = false;
  let lastFace = -1;
  let lastSX = 0;
  let lastSZ = 0;

  for (let pass = 0; pass < 3; pass++) {
    let movedThisPass = false;
    const forceRoof = pass === 2;
    for (let i = 0; i < structures.count; i++) {
      const sx = structures.posX[i]!;
      const sy = structures.posY[i]!;
      const sz = structures.posZ[i]!;
      const dx = pos.x - sx;
      const dz = pos.z - sz;
      const maxR = structures.boundingRadius[i]! + Math.SQRT2 * horizMargin + 0.1;
      if (dx * dx + dz * dz > maxR * maxR) continue;

      const botY = sy - structures.skirtDepth[i]!;
      const topY = sy + structures.height[i]! + topMargin;
      if (pos.y < botY || pos.y >= topY) continue;

      const yaw = structures.yawRad[i]!;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const lx = dx * cosY - dz * sinY;
      const lz = dx * sinY + dz * cosY;
      const halfW = structures.halfWidth[i]!;
      const halfD = structures.halfDepth[i]!;
      const limX = halfW + horizMargin;
      const limZ = halfD + horizMargin;
      if (Math.abs(lx) >= limX - 1e-5 || Math.abs(lz) >= limZ - 1e-5) continue;

      let bestFace = 0; // 0 = roof (+Y), 1 = +X, 2 = -X, 3 = +Z, 4 = -Z
      if (!forceRoof) {
        const allowRoof = structures.cameraLiftFlags[i] !== 0;
        const skierDx = skierX - sx;
        const skierDz = skierZ - sz;
        const skierLX = skierDx * cosY - skierDz * sinY;
        const skierLZ = skierDx * sinY + skierDz * cosY;
        const biasX = clamp(skierLX / Math.max(0.5, halfW), -1, 1);
        const biasZ = clamp(skierLZ / Math.max(0.5, halfD), -1, 1);

        const stickFace =
          hysteresis &&
          hysteresis.face >= 0 &&
          Math.hypot(sx - hysteresis.structX, sz - hysteresis.structZ) < CAMERA_STRUCTURE_MATCH_EPS_M
            ? hysteresis.face
            : -1;

        let bestCost: number;
        if (allowRoof) {
          bestCost = (topY - pos.y) * 0.9 - (stickFace === 0 ? CAMERA_STRUCTURE_FACE_HYSTERESIS_M : 0);
        } else {
          bestFace = 1;
          bestCost = Infinity;
        }

        const costPosX =
          (limX - lx) * (1.0 - 0.25 * biasX) - (stickFace === 1 ? CAMERA_STRUCTURE_FACE_HYSTERESIS_M : 0);
        if (costPosX < bestCost) {
          bestCost = costPosX;
          bestFace = 1;
        }
        const costNegX =
          (limX + lx) * (1.0 + 0.25 * biasX) - (stickFace === 2 ? CAMERA_STRUCTURE_FACE_HYSTERESIS_M : 0);
        if (costNegX < bestCost) {
          bestCost = costNegX;
          bestFace = 2;
        }
        const costPosZ =
          (limZ - lz) * (1.0 - 0.25 * biasZ) - (stickFace === 3 ? CAMERA_STRUCTURE_FACE_HYSTERESIS_M : 0);
        if (costPosZ < bestCost) {
          bestCost = costPosZ;
          bestFace = 3;
        }
        const costNegZ =
          (limZ + lz) * (1.0 + 0.25 * biasZ) - (stickFace === 4 ? CAMERA_STRUCTURE_FACE_HYSTERESIS_M : 0);
        if (costNegZ < bestCost) {
          bestFace = 4;
        }
      }

      if (bestFace === 0) {
        pos.y = topY;
      } else {
        let nextLX = lx;
        let nextLZ = lz;
        if (bestFace === 1) nextLX = limX;
        else if (bestFace === 2) nextLX = -limX;
        else if (bestFace === 3) nextLZ = limZ;
        else nextLZ = -limZ;
        pos.x = sx + nextLX * cosY + nextLZ * sinY;
        pos.z = sz - nextLX * sinY + nextLZ * cosY;
      }
      lastFace = bestFace;
      lastSX = sx;
      lastSZ = sz;
      movedThisPass = true;
      movedAny = true;
    }
    if (!movedThisPass) break;
  }

  if (hysteresis) {
    if (movedAny) {
      hysteresis.face = lastFace;
      hysteresis.structX = lastSX;
      hysteresis.structZ = lastSZ;
    } else {
      hysteresis.face = -1;
    }
  }

  return movedAny;
}

export interface MutableCameraPose {
  posX: number;
  posY: number;
  posZ: number;
  lookAtX: number;
  lookAtY: number;
  lookAtZ: number;
  rollRad: number;
  minHorizontalFovDeg: number;
  speedFovBoostDeg: number;
}

export function createMutableCameraPose(): MutableCameraPose {
  return {
    posX: 0,
    posY: 4,
    posZ: 10,
    lookAtX: 0,
    lookAtY: 0,
    lookAtZ: -18,
    rollRad: 0,
    minHorizontalFovDeg: 72,
    speedFovBoostDeg: 0,
  };
}

/**
 * Headless spring-damped chase camera rig operating strictly in World Space (X, Y, Z),
 * featuring carve roll, speed FOV boost, responsive minHorizontalFovDeg, and a 25m
 * look-ahead crest elevation probe to preserve sightlines over Black Diamond drop-offs.
 */
export class CameraRig {
  readonly prevCamera: MutableCameraPose = createMutableCameraPose();
  readonly currCamera: MutableCameraPose = createMutableCameraPose();

  private readonly framing: CameraFramingTuning;
  private chaseHeadingRad = 0;
  private crestLiftM = 0;
  private crestLookDropM = 0;
  private airLiftM = 0;
  private obstacleLiftM = 0;
  private gateDuckM = 0;
  private walkCameraBlend = 0;
  private airliftCamBlend = 0;
  private angelDescentCamBlend = 0;
  private goalVistaBlend = 0;
  private frontFaceNx = 0;
  private frontFaceNy = 1;
  private frontFaceNz = 0;
  private frontFaceBlend = 1;
  private readonly hardPushHysteresis: CameraPushHysteresis = {
    face: -1,
    structX: 0,
    structZ: 0,
  };
  private initialized = false;
  private readonly deckScratch: DeckSurfaceOut = createDeckSurfaceOut();

  constructor(framingTuning: CameraFramingTuning = CAMERA_FRAMING_TUNING) {
    this.framing = resolveActiveCameraFraming(framingTuning);
  }

  getCrestLiftM(): number {
    return this.crestLiftM;
  }

  private evaluateEffectiveGroundY(
    wx: number,
    wz: number,
    refY: number,
    surfaceQuery: SurfaceQueryView,
    decks?: RideableDeckPoolView,
  ): number {
    const terrainY = surfaceQuery.evaluateHeight(wx, wz);
    if (
      decks &&
      decks.count > 0 &&
      evaluateDeckSurfaceAt(wx, wz, refY, decks, this.deckScratch, 1.8)
    ) {
      return Math.max(terrainY, this.deckScratch.heightY);
    }
    return terrainY;
  }

  reset(
    skier: SkierPose,
    surface: SurfaceSample,
    surfaceQuery?: SurfaceQueryView,
    angelDescentCamWeight = 0,
    structures?: StructurePoolView,
    hazards?: HazardPoolView,
    trailWindow?: TrailWindowView,
    decks?: RideableDeckPoolView,
  ): void {
    this.initialized = true;
    this.chaseHeadingRad = skier.headingRad;
    this.crestLiftM = 0;
    this.crestLookDropM = 0;
    this.airLiftM = 0;
    this.obstacleLiftM = 0;
    this.gateDuckM = 0;
    this.walkCameraBlend = skier.walking ? 1 : 0;
    this.airliftCamBlend = 0;
    this.angelDescentCamBlend = clamp(angelDescentCamWeight, 0, 1);
    this.goalVistaBlend = 0;
    this.hardPushHysteresis.face = -1;

    const fwdX = -Math.sin(this.chaseHeadingRad);
    const fwdZ = -Math.cos(this.chaseHeadingRad);

    const skierOnDeck =
      decks !== undefined &&
      decks.count > 0 &&
      evaluateDeckSurfaceAt(skier.posX, skier.posZ, skier.posY, decks, this.deckScratch, 1.8);
    const deckIdx = skierOnDeck ? this.deckScratch.deckIndex : -1;
    const deckYaw = deckIdx >= 0 ? decks!.yawRad[deckIdx]! : 0;
    const deckPitch = deckIdx >= 0 ? decks!.pitchRad[deckIdx]! : 0;
    const baseGroundY = skierOnDeck
      ? Math.max(surface.groundY, this.deckScratch.heightY)
      : surface.groundY;
    const anchorSkierY = lerp(skier.posY, baseGroundY, this.angelDescentCamBlend);
    const trailDist = this.framing.resetTrailDistM + this.angelDescentCamBlend * 1.2;
    const sinDeckP = skierOnDeck ? Math.sin(deckPitch) : 0;
    const baseNx = skierOnDeck ? Math.sin(deckYaw) * sinDeckP : surface.normalX;
    const baseNy = skierOnDeck ? Math.cos(deckPitch) : surface.normalY;
    const baseNz = skierOnDeck ? Math.cos(deckYaw) * sinDeckP : surface.normalZ;
    const initAirClearance = Math.max(0, skier.posY - baseGroundY);
    if ((surface.valid || skierOnDeck) && baseNy >= 0.20) {
      const nLen = Math.hypot(baseNx, baseNy, baseNz);
      if (nLen > 1e-4) {
        const invLen = 1 / nLen;
        this.frontFaceNx = baseNx * invLen;
        this.frontFaceNy = baseNy * invLen;
        this.frontFaceNz = baseNz * invLen;
      } else {
        this.frontFaceNx = 0;
        this.frontFaceNy = 1;
        this.frontFaceNz = 0;
      }
    } else {
      this.frontFaceNx = 0;
      this.frontFaceNy = 1;
      this.frontFaceNz = 0;
    }
    this.frontFaceBlend = computeTargetFrontFaceBlend(
      skierOnDeck,
      surface.valid,
      surface.inChasmZone,
      baseNy,
      initAirClearance,
    );
    const elevatedOverChasm =
      !skierOnDeck && surface.inChasmZone && (!skier.grounded || initAirClearance > 0.5);
    const slopeRiseFallbackRatio = skierOnDeck
      ? Math.max(0, -Math.sin(deckPitch)) / Math.max(0.45, Math.cos(deckPitch))
      : elevatedOverChasm
        ? 0.22
        : undefined;
    const slopeRise = computeSlopeRiseForHeading(
      surface,
      fwdX,
      fwdZ,
      trailDist,
      !elevatedOverChasm && (surface.valid || skierOnDeck),
      baseNx,
      baseNy,
      baseNz,
      slopeRiseFallbackRatio,
    );

    let targetPosX = skier.posX - fwdX * trailDist;
    let targetPosZ = skier.posZ - fwdZ * trailDist;
    const targetGroundY = surfaceQuery
      ? this.evaluateEffectiveGroundY(targetPosX, targetPosZ, Number.NaN, surfaceQuery, decks)
      : baseGroundY;
    let targetPosY =
      Math.max(anchorSkierY, baseGroundY) +
      slopeRise +
      this.framing.resetBaseHeightM +
      this.angelDescentCamBlend * 0.35;
    if (surfaceQuery) {
      targetPosY = Math.max(targetPosY, targetGroundY + 2.6);
    }
    targetPosY = Math.max(
      targetPosY,
      computeEffectiveMinFrontFaceY(
        anchorSkierY,
        baseGroundY,
        targetPosX - skier.posX,
        targetPosZ - skier.posZ,
        skier,
        surface,
        skierOnDeck,
        baseNx,
        baseNy,
        baseNz,
      ),
    );

    const obstacleBlend = (1 - this.airliftCamBlend) * (1 - this.angelDescentCamBlend);
    const initObstacleLift =
      obstacleBlend > 1e-4
        ? computeTargetObstacleLiftM(
            skier.posX,
            skier.posZ,
            anchorSkierY,
            targetPosX,
            targetPosZ,
            targetPosY,
            targetGroundY,
            surface,
            surfaceQuery,
            structures,
            hazards,
            trailWindow,
            skierOnDeck,
            decks,
            this.deckScratch,
          ) * obstacleBlend
        : 0;
    this.obstacleLiftM = initObstacleLift;
    targetPosY += initObstacleLift;

    const initGateDuck = computeTargetGateDuckM(
      targetPosX,
      targetPosY,
      targetPosZ,
      trailWindow,
      decks,
    );
    this.gateDuckM = initGateDuck;
    evaluateSmoothGateCeiling(
      targetPosX,
      targetPosY - initGateDuck,
      targetPosZ,
      trailWindow,
      decks,
      _gateCeilingScratch,
    );
    targetPosY = _gateCeilingScratch.clampedY;

    const minInitCamY = surfaceQuery ? targetGroundY + 2.6 : Number.NEGATIVE_INFINITY;
    if (targetPosY < minInitCamY) {
      targetPosY = minInitCamY;
    }
    const initMinFrontFaceY = computeEffectiveMinFrontFaceY(
      anchorSkierY,
      baseGroundY,
      targetPosX - skier.posX,
      targetPosZ - skier.posZ,
      skier,
      surface,
      skierOnDeck,
      baseNx,
      baseNy,
      baseNz,
    );
    let effInitMinFrontFaceY = initMinFrontFaceY;
    if (_gateCeilingScratch.weight > 1e-3 && Number.isFinite(_gateCeilingScratch.clearY)) {
      const signGuardY =
        _gateCeilingScratch.clearY +
        Math.max(0, GATE_CLEARANCE_SPECS.cameraClearanceMarginM - 0.15);
      const cappedFrontFaceY = Math.max(minInitCamY, Math.min(initMinFrontFaceY, signGuardY));
      effInitMinFrontFaceY = lerp(
        initMinFrontFaceY,
        cappedFrontFaceY,
        _gateCeilingScratch.weight,
      );
    }
    targetPosY = Math.max(targetPosY, effInitMinFrontFaceY);

    if (structures && structures.count > 0) {
      _camPushScratch.x = targetPosX;
      _camPushScratch.y = targetPosY;
      _camPushScratch.z = targetPosZ;
      if (
        resolveCameraStructurePushOut(
          _camPushScratch,
          skier.posX,
          skier.posZ,
          structures,
          CAMERA_STRUCTURE_HARD_MARGIN_M,
          CAMERA_STRUCTURE_HARD_TOP_MARGIN_M,
          this.hardPushHysteresis,
        )
      ) {
        clampCameraHeightForTerrain(
          _camPushScratch,
          anchorSkierY,
          skier,
          surface,
          surfaceQuery,
          2.6,
          decks,
          this.deckScratch,
          skierOnDeck,
          baseGroundY,
          baseNx,
          baseNy,
          baseNz,
        );
        targetPosX = _camPushScratch.x;
        targetPosY = _camPushScratch.y;
        targetPosZ = _camPushScratch.z;
      }
    }

    const lookAheadM = this.framing.lookAheadM;
    const lookAtX = skier.posX + fwdX * lookAheadM;
    const initLookSlope = skierOnDeck
      ? Math.sin(deckPitch)
      : elevatedOverChasm
        ? -0.22
        : tangentYOrDefault(surface);
    const baseLookAtY = anchorSkierY + initLookSlope * lookAheadM + 0.6;
    let lookAtY =
      baseLookAtY +
      this.angelDescentCamBlend * 0.85 -
      Math.max(0, this.obstacleLiftM - this.gateDuckM) * CAMERA_OBSTACLE_LOOK_PITCH_RATIO;
    const lookAtZ = skier.posZ + fwdZ * lookAheadM;
    const framingGuardWeight = (1 - this.airliftCamBlend) * (1 - this.angelDescentCamBlend);
    if (framingGuardWeight > 1e-4) {
      const clampedLookY = clampLookAtYForSkierFraming(
        targetPosX,
        targetPosY,
        targetPosZ,
        skier.posX,
        anchorSkierY,
        skier.posZ,
        lookAtX,
        lookAtY,
        lookAtZ,
        PORTRAIT_FOV_TUNING.baseMinVerticalFovDeg,
      );
      lookAtY = lerp(lookAtY, clampedLookY, framingGuardWeight);
    }

    this.currCamera.posX = targetPosX;
    this.currCamera.posY = targetPosY;
    this.currCamera.posZ = targetPosZ;
    this.currCamera.lookAtX = lookAtX;
    this.currCamera.lookAtY = lookAtY;
    this.currCamera.lookAtZ = lookAtZ;
    this.currCamera.rollRad = 0;
    this.currCamera.minHorizontalFovDeg = this.framing.minHorizontalFovDeg;
    this.currCamera.speedFovBoostDeg = 0;

    this.capturePrevious();
  }

  capturePrevious(): void {
    this.prevCamera.posX = this.currCamera.posX;
    this.prevCamera.posY = this.currCamera.posY;
    this.prevCamera.posZ = this.currCamera.posZ;
    this.prevCamera.lookAtX = this.currCamera.lookAtX;
    this.prevCamera.lookAtY = this.currCamera.lookAtY;
    this.prevCamera.lookAtZ = this.currCamera.lookAtZ;
    this.prevCamera.rollRad = this.currCamera.rollRad;
    this.prevCamera.minHorizontalFovDeg = this.currCamera.minHorizontalFovDeg;
    this.prevCamera.speedFovBoostDeg = this.currCamera.speedFovBoostDeg;
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    this.prevCamera.posX -= dx;
    this.prevCamera.posY -= dy;
    this.prevCamera.posZ -= dz;
    this.prevCamera.lookAtX -= dx;
    this.prevCamera.lookAtY -= dy;
    this.prevCamera.lookAtZ -= dz;

    this.currCamera.posX -= dx;
    this.currCamera.posY -= dy;
    this.currCamera.posZ -= dz;
    this.currCamera.lookAtX -= dx;
    this.currCamera.lookAtY -= dy;
    this.currCamera.lookAtZ -= dz;
    this.hardPushHysteresis.structX -= dx;
    this.hardPushHysteresis.structZ -= dz;
  }

  update(
    dt: number,
    skier: SkierPose,
    surface: SurfaceSample,
    surfaceQuery: SurfaceQueryView,
    airlift?: AirliftState,
    angelDescentCamWeight = 0,
    structures?: StructurePoolView,
    hazards?: HazardPoolView,
    trailWindow?: TrailWindowView,
    goalVistaWeight = 0,
    decks?: RideableDeckPoolView,
    speedBoostIntensity = 0,
  ): void {
    if (!this.initialized) {
      this.reset(
        skier,
        surface,
        surfaceQuery,
        angelDescentCamWeight,
        structures,
        hazards,
        trailWindow,
        decks,
      );
      return;
    }

    const airliftCarryActive = Boolean(
      airlift &&
        airlift.active &&
        (airlift.phase === 'hoist' || airlift.phase === 'transit' || airlift.phase === 'dropoff'),
    );
    this.airliftCamBlend = damp(this.airliftCamBlend, airliftCarryActive ? 1 : 0, 5.5, dt);
    this.angelDescentCamBlend = damp(
      this.angelDescentCamBlend,
      clamp(angelDescentCamWeight, 0, 1),
      4.5,
      dt,
    );
    this.goalVistaBlend = damp(
      this.goalVistaBlend,
      clamp(goalVistaWeight, 0, 1),
      2.6,
      dt,
    );

    // Deck-aware skier base surface, normal, yaw & pitch (eliminates phantom gorge spikes & yaw flips)
    const skierOnDeck =
      decks !== undefined &&
      decks.count > 0 &&
      evaluateDeckSurfaceAt(skier.posX, skier.posZ, skier.posY, decks, this.deckScratch, 1.8);
    const deckIdx = skierOnDeck ? this.deckScratch.deckIndex : -1;
    const deckYaw = deckIdx >= 0 ? decks!.yawRad[deckIdx]! : 0;
    const deckPitch = deckIdx >= 0 ? decks!.pitchRad[deckIdx]! : 0;
    const deckCenterX = deckIdx >= 0 ? decks!.posX[deckIdx]! : 0;
    const deckCenterZ = deckIdx >= 0 ? decks!.posZ[deckIdx]! : 0;
    const baseGroundY = skierOnDeck
      ? Math.max(surface.groundY, this.deckScratch.heightY)
      : surface.groundY;
    const sinDeckP = skierOnDeck ? Math.sin(deckPitch) : 0;
    const baseNx = skierOnDeck ? Math.sin(deckYaw) * sinDeckP : surface.normalX;
    const baseNy = skierOnDeck ? Math.cos(deckPitch) : surface.normalY;
    const baseNz = skierOnDeck ? Math.cos(deckYaw) * sinDeckP : surface.normalZ;
    const airClearance = Math.max(0, skier.posY - baseGroundY);
    const elevatedOverChasm =
      !skierOnDeck && surface.inChasmZone && (!skier.grounded || airClearance > 0.5);

    // Blend chase yaw smoothly between downhill tangent and skier carving heading
    // (tracks skier heading closely while walking so uphill/sideways recovery stays framed)
    this.walkCameraBlend = damp(this.walkCameraBlend, skier.walking ? 1 : 0, 4.0, dt);
    const downhillYaw = skierOnDeck
      ? deckYaw
      : elevatedOverChasm
        ? this.chaseHeadingRad
        : Math.atan2(-surface.tangentX, -surface.tangentZ);
    const effectivePisteWeight = skierOnDeck ? 1 : clamp(surface.pisteWeight, 0, 1);
    const baseHeadingWeight = lerp(0.55, 0.36, effectivePisteWeight);
    const headingWeight = lerp(baseHeadingWeight, 1.0, this.walkCameraBlend);
    const targetYaw = lerpAngle(downhillYaw, skier.headingRad, headingWeight);
    const yawAlpha = 1 - Math.exp(-6.8 * dt);
    this.chaseHeadingRad = lerpAngle(this.chaseHeadingRad, targetYaw, yawAlpha);

    const fwdX = -Math.sin(this.chaseHeadingRad);
    const fwdZ = -Math.cos(this.chaseHeadingRad);

    // Dual-distance Look-Ahead Crest Elevation Probe (25m + 45m) + airtime lift for downhill sightlines
    const horizVel = Math.hypot(skier.velX, skier.velZ);
    const probeDirX = horizVel > 3.0 ? skier.velX / horizVel : -Math.sin(skier.headingRad);
    const probeDirZ = horizVel > 3.0 ? skier.velZ / horizVel : -Math.cos(skier.headingRad);
    const probeNearM = 25.0;
    const probeFarM = 45.0;
    const deckFwdX = skierOnDeck ? -Math.sin(deckYaw) : 0;
    const deckFwdZ = skierOnDeck ? -Math.cos(deckYaw) : 0;
    const followDeckAxis =
      skierOnDeck && probeDirX * deckFwdX + probeDirZ * deckFwdZ > 0.5;
    const deckAlongM = followDeckAxis
      ? (skier.posX - deckCenterX) * deckFwdX + (skier.posZ - deckCenterZ) * deckFwdZ
      : 0;
    const aheadNearX = followDeckAxis
      ? deckCenterX + deckFwdX * (deckAlongM + probeNearM)
      : skier.posX + probeDirX * probeNearM;
    const aheadNearZ = followDeckAxis
      ? deckCenterZ + deckFwdZ * (deckAlongM + probeNearM)
      : skier.posZ + probeDirZ * probeNearM;
    const aheadFarX = followDeckAxis
      ? deckCenterX + deckFwdX * (deckAlongM + probeFarM)
      : skier.posX + probeDirX * probeFarM;
    const aheadFarZ = followDeckAxis
      ? deckCenterZ + deckFwdZ * (deckAlongM + probeFarM)
      : skier.posZ + probeDirZ * probeFarM;
    const aheadNearY = this.evaluateEffectiveGroundY(
      aheadNearX,
      aheadNearZ,
      Number.NaN,
      surfaceQuery,
      decks,
    );
    const aheadFarY = this.evaluateEffectiveGroundY(
      aheadFarX,
      aheadFarZ,
      Number.NaN,
      surfaceQuery,
      decks,
    );
    const probeSlopeDirX = followDeckAxis ? deckFwdX : probeDirX;
    const probeSlopeDirZ = followDeckAxis ? deckFwdZ : probeDirZ;
    const probeSlope = elevatedOverChasm
      ? -0.22
      : surface.valid || skierOnDeck
        ? clamp(
            -(probeSlopeDirX * baseNx + probeSlopeDirZ * baseNz) / Math.max(0.35, baseNy),
            -1.2,
            0.8,
          )
        : tangentYOrDefault(surface);
    const nearDrop = Math.max(0, baseGroundY + probeSlope * probeNearM - aheadNearY);
    const farDrop = Math.max(0, baseGroundY + probeSlope * probeFarM - aheadFarY);
    const crestDrop = Math.max(nearDrop, farDrop * 0.65);
    // Raise camera and pitch look-at down into landing pocket when approaching convex brow
    const targetCrestLift = clamp((crestDrop - 0.25) * 0.8, 0, 5.0);
    const targetLookDrop = clamp((crestDrop - 0.25) * 0.55, 0, 3.8);
    this.crestLiftM = damp(this.crestLiftM, targetCrestLift, 4.5, dt);
    this.crestLookDropM = damp(this.crestLookDropM, targetLookDrop, 4.5, dt);

    const anchorSkierY = lerp(skier.posY, baseGroundY, this.angelDescentCamBlend);
    const targetAirLift = !skier.grounded
      ? clamp(airClearance * 0.28, 0, 1.8) * (1 - this.angelDescentCamBlend)
      : 0;
    this.airLiftM = damp(this.airLiftM, targetAirLift, 4.0, dt);

    const speedRatio = clamp((skier.speed - 12) / 24, 0, 1);
    const trailDist =
      lerp(this.framing.trailDistMinM, this.framing.trailDistMaxM, speedRatio) +
      lerp(0.3, 1.4, speedRatio) +
      this.airliftCamBlend * 5.8 +
      this.angelDescentCamBlend * 1.2 +
      this.goalVistaBlend * 5.2;
    const speedHeightBoost = lerp(0.55, 1.85, speedRatio);
    const baseHeight =
      lerp(this.framing.baseHeightMinM, this.framing.baseHeightMaxM, speedRatio) +
      speedHeightBoost +
      this.crestLiftM +
      this.airLiftM +
      this.airliftCamBlend * 3.4 +
      this.angelDescentCamBlend * 0.35 +
      this.goalVistaBlend * 0.85;
    const slopeRiseFallbackRatio = skierOnDeck
      ? Math.max(0, -Math.sin(deckPitch)) / Math.max(0.45, Math.cos(deckPitch))
      : elevatedOverChasm
        ? 0.22
        : undefined;
    const slopeRise = computeSlopeRiseForHeading(
      surface,
      fwdX,
      fwdZ,
      trailDist,
      !elevatedOverChasm && (surface.valid || skierOnDeck),
      baseNx,
      baseNy,
      baseNz,
      slopeRiseFallbackRatio,
    );

    let targetFfNx = 0;
    let targetFfNy = 1;
    let targetFfNz = 0;
    let ffNormLambda = 1.5;
    if (skierOnDeck) {
      targetFfNx = baseNx;
      targetFfNy = baseNy;
      targetFfNz = baseNz;
      ffNormLambda = 12.0;
    } else if (surface.valid && !surface.inChasmZone && baseNy >= 0.58) {
      targetFfNx = baseNx;
      targetFfNy = baseNy;
      targetFfNz = baseNz;
      ffNormLambda = skier.grounded && airClearance < 0.25 ? 7.5 : 2.5;
    }
    const nextFfNx = damp(this.frontFaceNx, targetFfNx, ffNormLambda, dt);
    const nextFfNy = damp(this.frontFaceNy, targetFfNy, ffNormLambda, dt);
    const nextFfNz = damp(this.frontFaceNz, targetFfNz, ffNormLambda, dt);
    const ffLen = Math.hypot(nextFfNx, nextFfNy, nextFfNz);
    if (ffLen > 1e-4) {
      const invFfLen = 1 / ffLen;
      this.frontFaceNx = nextFfNx * invFfLen;
      this.frontFaceNy = nextFfNy * invFfLen;
      this.frontFaceNz = nextFfNz * invFfLen;
    } else {
      this.frontFaceNx = 0;
      this.frontFaceNy = 1;
      this.frontFaceNz = 0;
    }
    const targetFfBlend = computeTargetFrontFaceBlend(
      skierOnDeck,
      surface.valid,
      surface.inChasmZone,
      baseNy,
      airClearance,
    );
    const ffBlendLambda = targetFfBlend < this.frontFaceBlend ? 10.0 : 5.0;
    this.frontFaceBlend = damp(this.frontFaceBlend, targetFfBlend, ffBlendLambda, dt);
    const ffAnchorY = skierOnDeck
      ? anchorSkierY
      : lerp(anchorSkierY, baseGroundY, smoothstep(0.05, 0.45, airClearance));

    let desiredPosX = skier.posX - fwdX * trailDist;
    let desiredPosZ = skier.posZ - fwdZ * trailDist;
    const desiredCamGroundY = this.evaluateEffectiveGroundY(
      desiredPosX,
      desiredPosZ,
      Number.NaN,
      surfaceQuery,
      decks,
    );
    const slopeAnchorY = Math.max(anchorSkierY, baseGroundY) + slopeRise + baseHeight;
    const terrainClearanceY = desiredCamGroundY + Math.max(2.6, baseHeight * 0.72);
    const desiredMinFrontFaceY = computeBlendedMinFrontFaceY(
      ffAnchorY,
      terrainClearanceY,
      desiredPosX - skier.posX,
      desiredPosZ - skier.posZ,
      surface,
      this.frontFaceNx,
      this.frontFaceNy,
      this.frontFaceNz,
      this.frontFaceBlend,
      skierOnDeck,
    );
    const baseDesiredPosY = Math.max(slopeAnchorY, terrainClearanceY, desiredMinFrontFaceY);

    const obstacleBlend = (1 - this.airliftCamBlend) * (1 - this.angelDescentCamBlend);
    const targetObstacleLift =
      obstacleBlend > 1e-4
        ? computeTargetObstacleLiftM(
            skier.posX,
            skier.posZ,
            anchorSkierY,
            desiredPosX,
            desiredPosZ,
            baseDesiredPosY,
            desiredCamGroundY,
            surface,
            surfaceQuery,
            structures,
            hazards,
            trailWindow,
            skierOnDeck,
            decks,
            this.deckScratch,
          ) * obstacleBlend
        : 0;
    const liftLambda = targetObstacleLift > this.obstacleLiftM ? 6.5 : 2.2;
    this.obstacleLiftM = damp(this.obstacleLiftM, targetObstacleLift, liftLambda, dt);
    let desiredPosY = baseDesiredPosY + this.obstacleLiftM;

    const airliftGateFactor = 1 - this.airliftCamBlend;
    const targetGateDuck =
      airliftGateFactor > 1e-4
        ? computeTargetGateDuckM(desiredPosX, desiredPosY, desiredPosZ, trailWindow, decks) *
          airliftGateFactor
        : 0;
    const duckLambda = targetGateDuck > this.gateDuckM ? 15.0 : 3.5;
    this.gateDuckM = damp(this.gateDuckM, targetGateDuck, duckLambda, dt);
    desiredPosY -= this.gateDuckM;

    if (structures && structures.count > 0) {
      _camPushScratch.x = desiredPosX;
      _camPushScratch.y = desiredPosY;
      _camPushScratch.z = desiredPosZ;
      if (
        resolveCameraStructurePushOut(
          _camPushScratch,
          skier.posX,
          skier.posZ,
          structures,
          CAMERA_STRUCTURE_SOFT_MARGIN_M,
          CAMERA_STRUCTURE_SOFT_TOP_MARGIN_M,
        )
      ) {
        clampCameraHeightForTerrain(
          _camPushScratch,
          anchorSkierY,
          skier,
          surface,
          surfaceQuery,
          Math.max(2.6, baseHeight * 0.72),
          decks,
          this.deckScratch,
          skierOnDeck,
          baseGroundY,
          baseNx,
          baseNy,
          baseNz,
        );
        desiredPosX = _camPushScratch.x;
        desiredPosY = _camPushScratch.y;
        desiredPosZ = _camPushScratch.z;
      }
    }

    const posLambda = 9.0;
    this.currCamera.posX = damp(this.currCamera.posX, desiredPosX, posLambda, dt);
    this.currCamera.posY = damp(this.currCamera.posY, desiredPosY, posLambda * 0.85, dt);
    this.currCamera.posZ = damp(this.currCamera.posZ, desiredPosZ, posLambda, dt);

    const gateCeilingWeight = 1 - smoothstep(0.0, 0.35, this.airliftCamBlend);
    let effGateW = 0;
    let activeGateClearY = Number.POSITIVE_INFINITY;
    if (gateCeilingWeight > 1e-3) {
      evaluateSmoothGateCeiling(
        this.currCamera.posX,
        this.currCamera.posY,
        this.currCamera.posZ,
        trailWindow,
        decks,
        _gateCeilingScratch,
      );
      if (_gateCeilingScratch.clampedY < this.currCamera.posY) {
        this.currCamera.posY = lerp(
          this.currCamera.posY,
          _gateCeilingScratch.clampedY,
          gateCeilingWeight,
        );
      }
      effGateW = _gateCeilingScratch.weight * gateCeilingWeight;
      activeGateClearY = _gateCeilingScratch.clearY;
    }

    const actualCamGroundY = this.evaluateEffectiveGroundY(
      this.currCamera.posX,
      this.currCamera.posZ,
      Number.NaN,
      surfaceQuery,
      decks,
    );
    const minCamY = actualCamGroundY + 2.0;
    if (this.currCamera.posY < minCamY) {
      this.currCamera.posY = minCamY;
    }

    const minFrontFaceY = computeBlendedMinFrontFaceY(
      ffAnchorY,
      minCamY,
      this.currCamera.posX - skier.posX,
      this.currCamera.posZ - skier.posZ,
      surface,
      this.frontFaceNx,
      this.frontFaceNy,
      this.frontFaceNz,
      this.frontFaceBlend,
      skierOnDeck,
    );
    let effMinFrontFaceY = minFrontFaceY;
    if (effGateW > 1e-3 && Number.isFinite(activeGateClearY) && Number.isFinite(minFrontFaceY)) {
      const signGuardY =
        activeGateClearY + Math.max(0, GATE_CLEARANCE_SPECS.cameraClearanceMarginM - 0.15);
      const cappedFrontFaceY = Math.max(minCamY, Math.min(minFrontFaceY, signGuardY));
      effMinFrontFaceY = lerp(minFrontFaceY, cappedFrontFaceY, effGateW);
    }
    if (this.currCamera.posY < effMinFrontFaceY) {
      this.currCamera.posY = effMinFrontFaceY;
    }

    if (structures && structures.count > 0) {
      _camPushScratch.x = this.currCamera.posX;
      _camPushScratch.y = this.currCamera.posY;
      _camPushScratch.z = this.currCamera.posZ;
      if (
        resolveCameraStructurePushOut(
          _camPushScratch,
          skier.posX,
          skier.posZ,
          structures,
          CAMERA_STRUCTURE_HARD_MARGIN_M,
          CAMERA_STRUCTURE_HARD_TOP_MARGIN_M,
          this.hardPushHysteresis,
        )
      ) {
        clampCameraHeightForTerrain(
          _camPushScratch,
          anchorSkierY,
          skier,
          surface,
          surfaceQuery,
          2.0,
          decks,
          this.deckScratch,
          skierOnDeck,
          baseGroundY,
          baseNx,
          baseNy,
          baseNz,
        );
        this.currCamera.posX = _camPushScratch.x;
        this.currCamera.posY = _camPushScratch.y;
        this.currCamera.posZ = _camPushScratch.z;
      }
    } else {
      this.hardPushHysteresis.face = -1;
    }

    this.currCamera.minHorizontalFovDeg = this.framing.minHorizontalFovDeg;
    const boostFovDeg = clamp(speedBoostIntensity, 0, 1) * 3.8;
    const targetFovBoost = Math.max(
      speedRatio * this.framing.maxSpeedFovBoostDeg + boostFovDeg,
      this.goalVistaBlend * 7.5,
    );
    this.currCamera.speedFovBoostDeg = damp(
      this.currCamera.speedFovBoostDeg,
      targetFovBoost,
      4.0,
      dt,
    );
    const framingGuardWeight = (1 - this.airliftCamBlend) * (1 - this.angelDescentCamBlend);
    const minVfovDeg =
      PORTRAIT_FOV_TUNING.baseMinVerticalFovDeg + this.currCamera.speedFovBoostDeg * 0.6;

    // Look further ahead at high speed and pitch down over convex rollers so hazards & ramps read early
    const lookAheadM = this.framing.lookAheadM + lerp(2.0, 14.0, speedRatio);
    const desiredLookX = skier.posX + fwdX * lookAheadM;
    const desiredLookZ = skier.posZ + fwdZ * lookAheadM;
    const aheadLookProbeX = followDeckAxis
      ? deckCenterX + deckFwdX * (deckAlongM + lookAheadM)
      : desiredLookX;
    const aheadLookProbeZ = followDeckAxis
      ? deckCenterZ + deckFwdZ * (deckAlongM + lookAheadM)
      : desiredLookZ;
    const aheadLookY = this.evaluateEffectiveGroundY(
      aheadLookProbeX,
      aheadLookProbeZ,
      Number.NaN,
      surfaceQuery,
      decks,
    );
    const lookSlope = elevatedOverChasm
      ? -0.22
      : surface.valid || skierOnDeck
        ? clamp(-(fwdX * baseNx + fwdZ * baseNz) / Math.max(0.35, baseNy), -1.2, 0.8)
        : tangentYOrDefault(surface);

    const linearLookY = anchorSkierY + lookSlope * lookAheadM;
    const terrainLookY =
      aheadLookY < linearLookY
        ? lerp(linearLookY, aheadLookY, 0.78)
        : Math.max(aheadLookY, linearLookY);
    const baseDesiredLookY =
      terrainLookY +
      0.45 -
      this.crestLookDropM -
      Math.max(0, this.obstacleLiftM - this.gateDuckM) * CAMERA_OBSTACLE_LOOK_PITCH_RATIO;
    let desiredLookY =
      airlift && this.airliftCamBlend > 0.01
        ? lerp(
            baseDesiredLookY,
            lerp(skier.posY + 1.1, airlift.heliY - 1.2, 0.38),
            this.airliftCamBlend,
          )
        : baseDesiredLookY + this.angelDescentCamBlend * 0.85;
    if (framingGuardWeight > 1e-4) {
      const clampedDesiredLookY = clampLookAtYForSkierFraming(
        desiredPosX,
        desiredPosY,
        desiredPosZ,
        skier.posX,
        anchorSkierY,
        skier.posZ,
        desiredLookX,
        desiredLookY,
        desiredLookZ,
        minVfovDeg,
      );
      desiredLookY = lerp(desiredLookY, clampedDesiredLookY, framingGuardWeight);
    }

    const lookLambda = 11.5;
    this.currCamera.lookAtX = damp(this.currCamera.lookAtX, desiredLookX, lookLambda, dt);
    this.currCamera.lookAtY = damp(this.currCamera.lookAtY, desiredLookY, lookLambda, dt);
    this.currCamera.lookAtZ = damp(this.currCamera.lookAtZ, desiredLookZ, lookLambda, dt);

    if (framingGuardWeight > 1e-4) {
      const clampedCurrLookY = clampLookAtYForSkierFraming(
        this.currCamera.posX,
        this.currCamera.posY,
        this.currCamera.posZ,
        skier.posX,
        anchorSkierY,
        skier.posZ,
        this.currCamera.lookAtX,
        this.currCamera.lookAtY,
        this.currCamera.lookAtZ,
        minVfovDeg,
      );
      this.currCamera.lookAtY = lerp(this.currCamera.lookAtY, clampedCurrLookY, framingGuardWeight);
    }

    this.currCamera.rollRad = damp(
      this.currCamera.rollRad,
      -skier.carveAngleRad * 0.14,
      10.0,
      dt,
    );
  }

  getReadonlyPrev(): CameraPose {
    return this.prevCamera;
  }

  getReadonlyCurr(): CameraPose {
    return this.currCamera;
  }
}

function tangentYOrDefault(surface: SurfaceSample): number {
  return surface.valid ? surface.tangentY : -0.22;
}

function computeUphillSlopeRise(surface: SurfaceSample, trailDist: number): number {
  const horizTangent = surface.valid
    ? Math.max(0.45, Math.hypot(surface.tangentX, surface.tangentZ))
    : 0.975;
  const downhillY = Math.max(0, -tangentYOrDefault(surface));
  return (downhillY / horizTangent) * trailDist;
}

function computeSlopeRiseForHeading(
  surface: SurfaceSample,
  fwdX: number,
  fwdZ: number,
  trailDist: number,
  surfaceValid = surface.valid,
  normalX = surface.normalX,
  normalY = surface.normalY,
  normalZ = surface.normalZ,
  fallbackSlopeRatio?: number,
): number {
  const trailUphillSlope = surfaceValid
    ? Math.max(
        0,
        (fwdX * normalX + fwdZ * normalZ) / Math.max(0.35, normalY),
      )
    : (fallbackSlopeRatio ?? 0.22);
  const uphillSlope = surfaceValid
    ? clamp(
        -(fwdX * normalX + fwdZ * normalZ) / Math.max(0.35, normalY),
        0,
        1.2,
      )
    : 0;
  const downhillFallbackWeight = 1 - smoothstep(0.02, 0.22, uphillSlope);
  const downhillRise =
    fallbackSlopeRatio !== undefined
      ? fallbackSlopeRatio * trailDist
      : computeUphillSlopeRise(surface, trailDist);
  return Math.max(
    downhillRise * downhillFallbackWeight,
    trailUphillSlope * trailDist,
  );
}

/**
 * Clamps camera `lookAtY` into the vertical pitch range that keeps the skier's feet and head
 * comfortably inside the minimum vertical FOV frustum (zero allocations).
 */
export function clampLookAtYForSkierFraming(
  camX: number,
  camY: number,
  camZ: number,
  skierX: number,
  anchorSkierY: number,
  skierZ: number,
  lookX: number,
  lookY: number,
  lookZ: number,
  minVfovDeg: number,
): number {
  const lookDx = lookX - camX;
  const lookDz = lookZ - camZ;
  const lookDistXZ = Math.hypot(lookDx, lookDz);
  if (lookDistXZ < 1e-3) return lookY;

  const invDist = 1 / lookDistXZ;
  const uX = lookDx * invDist;
  const uZ = lookDz * invDist;
  const skierForwardM = (skierX - camX) * uX + (skierZ - camZ) * uZ;
  if (skierForwardM <= 0.5) return lookY;

  const safeVfovDeg = Number.isFinite(minVfovDeg) ? clamp(minVfovDeg, 30, 140) : 52;
  const tanHalfVfov = Math.tan((safeVfovDeg * Math.PI) / 360);
  const maxFeetOffsetRad = Math.atan(tanHalfVfov * CAMERA_MAX_FEET_BOTTOM_NDC);
  const maxHeadOffsetRad = Math.atan(tanHalfVfov * CAMERA_MAX_HEAD_TOP_NDC);

  const feetAngleRad = Math.atan2(anchorSkierY - CAMERA_SKIER_FEET_MARGIN_M - camY, skierForwardM);
  const headAngleRad = Math.atan2(anchorSkierY + CAMERA_SKIER_TOP_HEIGHT_M - camY, skierForwardM);

  const maxCamPitchRad = clamp(
    feetAngleRad + maxFeetOffsetRad,
    -CAMERA_MAX_PITCH_RAD,
    CAMERA_MAX_PITCH_RAD,
  );
  const minCamPitchRad = clamp(
    headAngleRad - maxHeadOffsetRad,
    -CAMERA_MAX_PITCH_RAD,
    maxCamPitchRad,
  );

  const maxLookY = camY + Math.tan(maxCamPitchRad) * lookDistXZ;
  const minLookY = camY + Math.tan(minCamPitchRad) * lookDistXZ;
  return clamp(lookY, minLookY, maxLookY);
}

export function computeMinFrontFaceY(
  skierPosY: number,
  camDx: number,
  camDz: number,
  surface: SurfaceSample,
  normalX = surface.normalX,
  normalY = surface.normalY,
  normalZ = surface.normalZ,
): number {
  const k = 0.14;
  const ny = normalY;
  const b = -(camDx * normalX + camDz * normalZ);
  const hSq = camDx * camDx + camDz * camDz;
  const a = ny * ny - k * k;
  const safePlaneOffset = clamp(b / Math.max(0.15, ny), -6.0, 26.0) + 2.2;
  const exactOffsetY =
    a > 1e-4
      ? Math.min((b * ny + k * Math.sqrt(Math.max(0, b * b + a * hSq))) / a, 28.2)
      : 28.2;
  return skierPosY + Math.max(exactOffsetY, safePlaneOffset);
}
