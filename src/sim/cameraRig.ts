import {
  CAMERA_FRAMING_TUNING,
  resolveActiveCameraFraming,
  type CameraFramingTuning,
} from '../content/visibilityTuning';
import { clamp, damp, lerp, lerpAngle } from '../core/math';
import {
  createDeckSurfaceOut,
  createOverhangObbSampleOut,
  evaluateDeckSurfaceAt,
  findOverhangContainingPoint,
  type AirliftState,
  type CameraPose,
  type DeckSurfaceOut,
  type OverhangObbSampleOut,
  type OverhangPoolView,
  type RideableDeckPoolView,
  type SkierPose,
  type SurfaceQueryView,
  type SurfaceSample,
} from './contracts';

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
  private walkCameraBlend = 0;
  private airliftCamBlend = 0;
  private angelDescentCamBlend = 0;
  private overhangDuckBlend = 0;
  private initialized = false;
  private readonly deckScratch: DeckSurfaceOut = createDeckSurfaceOut();
  private readonly ohSkierScratch: OverhangObbSampleOut = createOverhangObbSampleOut();
  private readonly ohCamScratch: OverhangObbSampleOut = createOverhangObbSampleOut();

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
    decks?: RideableDeckPoolView,
    overhangs?: OverhangPoolView,
  ): void {
    this.initialized = true;
    this.chaseHeadingRad = skier.headingRad;
    this.crestLiftM = 0;
    this.crestLookDropM = 0;
    this.airLiftM = 0;
    this.walkCameraBlend = skier.walking ? 1 : 0;
    this.airliftCamBlend = 0;
    this.angelDescentCamBlend = clamp(angelDescentCamWeight, 0, 1);

    const skierInDuckZone =
      overhangs !== undefined &&
      overhangs.count > 0 &&
      findOverhangContainingPoint(
        skier.posX,
        skier.posZ,
        overhangs,
        this.ohSkierScratch,
        2.0,
        10.0,
        10.0,
      );
    this.overhangDuckBlend = skierInDuckZone ? 1 : 0;

    const fwdX = -Math.sin(this.chaseHeadingRad);
    const fwdZ = -Math.cos(this.chaseHeadingRad);

    const skierOnDeck =
      decks !== undefined &&
      decks.count > 0 &&
      evaluateDeckSurfaceAt(skier.posX, skier.posZ, skier.posY, decks, this.deckScratch, 1.8);
    const baseGroundY = skierOnDeck
      ? Math.max(surface.groundY, this.deckScratch.heightY)
      : surface.groundY;
    const anchorSkierY = lerp(skier.posY, baseGroundY, this.angelDescentCamBlend);
    const rawTrailDist = this.framing.resetTrailDistM + this.angelDescentCamBlend * 1.2;
    const trailDist = lerp(rawTrailDist, Math.min(rawTrailDist, 6.2), this.overhangDuckBlend);
    const rawBaseHeight = this.framing.resetBaseHeightM + this.angelDescentCamBlend * 0.35;
    const baseHeight = lerp(rawBaseHeight, 2.2, this.overhangDuckBlend);
    const baseNx = skierOnDeck ? this.deckScratch.normalX : surface.normalX;
    const baseNy = skierOnDeck ? this.deckScratch.normalY : surface.normalY;
    const baseNz = skierOnDeck ? this.deckScratch.normalZ : surface.normalZ;
    const trailUphillSlope = surface.valid || skierOnDeck
      ? Math.max(0, (fwdX * baseNx + fwdZ * baseNz) / Math.max(0.35, baseNy))
      : 0.22;
    const slopeRise = Math.max(
      computeUphillSlopeRise(surface, trailDist),
      trailUphillSlope * trailDist,
    );

    const targetPosX = skier.posX - fwdX * trailDist;
    const targetPosZ = skier.posZ - fwdZ * trailDist;
    const camUnderOverhang =
      overhangs !== undefined &&
      overhangs.count > 0 &&
      findOverhangContainingPoint(
        targetPosX,
        targetPosZ,
        overhangs,
        this.ohCamScratch,
        0.6,
        0.9,
        0.9,
      );
    if (camUnderOverhang) {
      this.overhangDuckBlend = 1;
    }

    let targetPosY = Math.max(anchorSkierY, baseGroundY) + slopeRise + baseHeight;
    let camGroundY = baseGroundY;
    if (surfaceQuery) {
      camGroundY = this.evaluateEffectiveGroundY(
        targetPosX,
        targetPosZ,
        Number.NaN,
        surfaceQuery,
        decks,
      );
      targetPosY = Math.max(targetPosY, camGroundY + (camUnderOverhang ? 1.4 : 2.6));
    }
    if (!camUnderOverhang && this.overhangDuckBlend < 0.05 && surface.valid && surface.normalY >= 0.20) {
      targetPosY = Math.max(
        targetPosY,
        computeMinFrontFaceY(
          anchorSkierY,
          targetPosX - skier.posX,
          targetPosZ - skier.posZ,
          surface,
        ),
      );
    }
    if (camUnderOverhang) {
      targetPosY = Math.max(
        camGroundY + 1.4,
        Math.min(targetPosY, this.ohCamScratch.ceilingY - 0.9),
      );
    }

    const lookAheadM = this.framing.lookAheadM;
    const lookAtX = skier.posX + fwdX * lookAheadM;
    const baseLookAtY = anchorSkierY + tangentYOrDefault(surface) * lookAheadM + 0.6;
    const lookAtY = baseLookAtY + this.angelDescentCamBlend * 0.85;
    const lookAtZ = skier.posZ + fwdZ * lookAheadM;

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
  }

  update(
    dt: number,
    skier: SkierPose,
    surface: SurfaceSample,
    surfaceQuery: SurfaceQueryView,
    airlift?: AirliftState,
    angelDescentCamWeight = 0,
    decks?: RideableDeckPoolView,
    overhangs?: OverhangPoolView,
  ): void {
    if (!this.initialized) {
      this.reset(skier, surface, surfaceQuery, angelDescentCamWeight, decks, overhangs);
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

    // Anticipatory overhang OBB duck when skier approaches/traverses an overhang OR camera XZ is inside OBB
    const hasOverhangs = overhangs !== undefined && overhangs.count > 0;
    const skierInOverhangZone =
      hasOverhangs &&
      findOverhangContainingPoint(
        skier.posX,
        skier.posZ,
        overhangs,
        this.ohSkierScratch,
        2.0,
        10.0,
        10.0,
      );
    const prevCamInOverhang =
      hasOverhangs &&
      findOverhangContainingPoint(
        this.currCamera.posX,
        this.currCamera.posZ,
        overhangs,
        this.ohCamScratch,
        0.6,
        0.9,
        0.9,
      );
    const targetDuck = skierInOverhangZone || prevCamInOverhang ? 1 : 0;
    this.overhangDuckBlend = damp(
      this.overhangDuckBlend,
      targetDuck,
      targetDuck > this.overhangDuckBlend ? 8.5 : 5.0,
      dt,
    );

    // Blend chase yaw smoothly between downhill tangent and skier carving heading
    // (tracks skier heading closely while walking so uphill/sideways recovery stays framed)
    this.walkCameraBlend = damp(this.walkCameraBlend, skier.walking ? 1 : 0, 4.0, dt);
    const downhillYaw = Math.atan2(-surface.tangentX, -surface.tangentZ);
    const baseHeadingWeight = lerp(0.55, 0.36, clamp(surface.pisteWeight, 0, 1));
    const headingWeight = lerp(baseHeadingWeight, 1.0, this.walkCameraBlend);
    const targetYaw = lerpAngle(downhillYaw, skier.headingRad, headingWeight);
    const yawAlpha = 1 - Math.exp(-6.8 * dt);
    this.chaseHeadingRad = lerpAngle(this.chaseHeadingRad, targetYaw, yawAlpha);

    const fwdX = -Math.sin(this.chaseHeadingRad);
    const fwdZ = -Math.cos(this.chaseHeadingRad);

    // Deck-aware skier base surface & normal (eliminates phantom gorge crestLiftM & airLiftM!)
    const skierOnDeck =
      decks !== undefined &&
      decks.count > 0 &&
      evaluateDeckSurfaceAt(skier.posX, skier.posZ, skier.posY, decks, this.deckScratch, 1.8);
    const baseGroundY = skierOnDeck
      ? Math.max(surface.groundY, this.deckScratch.heightY)
      : surface.groundY;
    const baseNx = skierOnDeck ? this.deckScratch.normalX : surface.normalX;
    const baseNy = skierOnDeck ? this.deckScratch.normalY : surface.normalY;
    const baseNz = skierOnDeck ? this.deckScratch.normalZ : surface.normalZ;

    // Dual-distance Look-Ahead Crest Elevation Probe (25m + 45m) + airtime lift for downhill sightlines
    const horizVel = Math.hypot(skier.velX, skier.velZ);
    const probeDirX = horizVel > 3.0 ? skier.velX / horizVel : -Math.sin(skier.headingRad);
    const probeDirZ = horizVel > 3.0 ? skier.velZ / horizVel : -Math.cos(skier.headingRad);
    const probeNearM = 25.0;
    const probeFarM = 45.0;
    const aheadNearY = this.evaluateEffectiveGroundY(
      skier.posX + probeDirX * probeNearM,
      skier.posZ + probeDirZ * probeNearM,
      Number.NaN,
      surfaceQuery,
      decks,
    );
    const aheadFarY = this.evaluateEffectiveGroundY(
      skier.posX + probeDirX * probeFarM,
      skier.posZ + probeDirZ * probeFarM,
      Number.NaN,
      surfaceQuery,
      decks,
    );
    const probeSlope = surface.valid || skierOnDeck
      ? clamp(
          -(probeDirX * baseNx + probeDirZ * baseNz) / Math.max(0.35, baseNy),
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
    const airClearance = Math.max(0, skier.posY - baseGroundY);
    const targetAirLift = !skier.grounded
      ? clamp(airClearance * 0.28, 0, 1.8) * (1 - this.angelDescentCamBlend)
      : 0;
    this.airLiftM = damp(this.airLiftM, targetAirLift, 4.0, dt);

    const speedRatio = clamp((skier.speed - 12) / 24, 0, 1);
    const rawTrailDist =
      lerp(this.framing.trailDistMinM, this.framing.trailDistMaxM, speedRatio) +
      lerp(0.3, 1.4, speedRatio) +
      this.airliftCamBlend * 5.8 +
      this.angelDescentCamBlend * 1.2;
    const trailDist = lerp(rawTrailDist, Math.min(rawTrailDist, 6.2), this.overhangDuckBlend);

    const speedHeightBoost = lerp(0.55, 1.85, speedRatio);
    const rawBaseHeight =
      lerp(this.framing.baseHeightMinM, this.framing.baseHeightMaxM, speedRatio) +
      speedHeightBoost +
      this.crestLiftM +
      this.airLiftM +
      this.airliftCamBlend * 3.4 +
      this.angelDescentCamBlend * 0.35;
    const baseHeight = lerp(rawBaseHeight, 2.2, this.overhangDuckBlend);

    const trailUphillSlope = surface.valid || skierOnDeck
      ? Math.max(0, (fwdX * baseNx + fwdZ * baseNz) / Math.max(0.35, baseNy))
      : 0.22;
    const slopeRise = Math.max(
      computeUphillSlopeRise(surface, trailDist),
      trailUphillSlope * trailDist,
    );

    const desiredPosX = skier.posX - fwdX * trailDist;
    const desiredPosZ = skier.posZ - fwdZ * trailDist;
    const desiredCamGroundY = this.evaluateEffectiveGroundY(
      desiredPosX,
      desiredPosZ,
      Number.NaN,
      surfaceQuery,
      decks,
    );
    const slopeAnchorY = Math.max(anchorSkierY, baseGroundY) + slopeRise + baseHeight;
    const desiredClearanceMin = lerp(2.6, 1.4, this.overhangDuckBlend);
    const terrainClearanceY =
      desiredCamGroundY + Math.max(desiredClearanceMin, baseHeight * lerp(0.72, 0.55, this.overhangDuckBlend));
    let desiredPosY = Math.max(slopeAnchorY, terrainClearanceY);
    if (
      hasOverhangs &&
      findOverhangContainingPoint(
        desiredPosX,
        desiredPosZ,
        overhangs,
        this.ohCamScratch,
        0.6,
        0.9,
        0.9,
      )
    ) {
      desiredPosY = Math.max(
        desiredCamGroundY + 1.4,
        Math.min(desiredPosY, this.ohCamScratch.ceilingY - 0.9),
      );
    }

    const posLambda = 9.0;
    this.currCamera.posX = damp(this.currCamera.posX, desiredPosX, posLambda, dt);
    this.currCamera.posY = damp(this.currCamera.posY, desiredPosY, posLambda * 0.85, dt);
    this.currCamera.posZ = damp(this.currCamera.posZ, desiredPosZ, posLambda, dt);

    const actualCamGroundY = this.evaluateEffectiveGroundY(
      this.currCamera.posX,
      this.currCamera.posZ,
      Number.NaN,
      surfaceQuery,
      decks,
    );
    const camUnderOverhang =
      hasOverhangs &&
      findOverhangContainingPoint(
        this.currCamera.posX,
        this.currCamera.posZ,
        overhangs,
        this.ohCamScratch,
        0.6,
        0.9,
        0.9,
      );
    const minCamFloorOffset = camUnderOverhang ? 1.4 : lerp(2.0, 1.4, this.overhangDuckBlend);
    const minCamY = actualCamGroundY + minCamFloorOffset;
    if (this.currCamera.posY < minCamY) {
      this.currCamera.posY = minCamY;
    }

    if (
      !camUnderOverhang &&
      this.overhangDuckBlend < 0.05 &&
      surface.valid &&
      surface.normalY >= 0.20
    ) {
      const minFrontFaceY = computeMinFrontFaceY(
        anchorSkierY,
        this.currCamera.posX - skier.posX,
        this.currCamera.posZ - skier.posZ,
        surface,
      );
      if (this.currCamera.posY < minFrontFaceY) {
        this.currCamera.posY = minFrontFaceY;
      }
    }

    if (camUnderOverhang) {
      const ceilingYAtCamXZ = this.ohCamScratch.ceilingY;
      this.currCamera.posY = Math.max(
        actualCamGroundY + 1.4,
        Math.min(this.currCamera.posY, ceilingYAtCamXZ - 0.9),
      );
    }

    // Look further ahead at high speed and pitch down over convex rollers so hazards & ramps read early
    const lookAheadM = this.framing.lookAheadM + lerp(2.0, 14.0, speedRatio);
    const desiredLookX = skier.posX + fwdX * lookAheadM;
    const desiredLookZ = skier.posZ + fwdZ * lookAheadM;
    const aheadLookY = this.evaluateEffectiveGroundY(
      desiredLookX,
      desiredLookZ,
      Number.NaN,
      surfaceQuery,
      decks,
    );
    const lookSlope = surface.valid || skierOnDeck
      ? clamp(-(fwdX * baseNx + fwdZ * baseNz) / Math.max(0.35, baseNy), -1.2, 0.8)
      : tangentYOrDefault(surface);

    const linearLookY = anchorSkierY + lookSlope * lookAheadM;
    const terrainLookY =
      aheadLookY < linearLookY
        ? lerp(linearLookY, aheadLookY, 0.78)
        : Math.max(aheadLookY, linearLookY);
    const baseDesiredLookY = terrainLookY + 0.45 - this.crestLookDropM;
    const desiredLookY =
      airlift && this.airliftCamBlend > 0.01
        ? lerp(
            baseDesiredLookY,
            lerp(skier.posY + 1.1, airlift.heliY - 1.2, 0.38),
            this.airliftCamBlend,
          )
        : baseDesiredLookY + this.angelDescentCamBlend * 0.85;

    const lookLambda = 11.5;
    this.currCamera.lookAtX = damp(this.currCamera.lookAtX, desiredLookX, lookLambda, dt);
    this.currCamera.lookAtY = damp(this.currCamera.lookAtY, desiredLookY, lookLambda, dt);
    this.currCamera.lookAtZ = damp(this.currCamera.lookAtZ, desiredLookZ, lookLambda, dt);

    this.currCamera.rollRad = damp(
      this.currCamera.rollRad,
      -skier.carveAngleRad * 0.14,
      10.0,
      dt,
    );
    this.currCamera.minHorizontalFovDeg = this.framing.minHorizontalFovDeg;
    this.currCamera.speedFovBoostDeg = damp(
      this.currCamera.speedFovBoostDeg,
      speedRatio * this.framing.maxSpeedFovBoostDeg,
      4.0,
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

function computeMinFrontFaceY(
  skierPosY: number,
  camDx: number,
  camDz: number,
  surface: SurfaceSample,
): number {
  const k = 0.14;
  const ny = surface.normalY;
  const b = -(camDx * surface.normalX + camDz * surface.normalZ);
  const hSq = camDx * camDx + camDz * camDz;
  const a = ny * ny - k * k;
  const exactOffsetY = (b * ny + k * Math.sqrt(b * b + a * hSq)) / a;
  const safePlaneOffset = clamp(b / ny, -6.0, 26.0) + 2.2;
  return skierPosY + Math.max(exactOffsetY, safePlaneOffset);
}
