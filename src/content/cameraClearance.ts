import { clamp } from '../core/math';
import { DEFAULT_SCENERY_TIER_RULES } from './sceneryRules';
import type { HazardDef, LandmarkColliderSpec, SceneryTierRule } from './types';

export interface GateClearanceSpecs {
  readonly defaultHalfSpanM: number;
  readonly minHalfSpanM: number;
  readonly maxHalfSpanM: number;
  readonly postInsetFromCorridorM: number;
  readonly beamY: number;
  readonly logRadiusM: number;
  readonly hangingSignPivotDropM: number;
  readonly hangingSignHeightM: number;
  readonly hangingSignScaleDivisorM: number;
  readonly hangingSignScaleMin: number;
  readonly hangingSignScaleMax: number;
  readonly cameraClearanceMarginM: number;
  readonly cameraMinClearY: number;
}

/**
 * Shared gate arch and hanging-sign geometry bounds consumed by both procedural gate builders
 * (`trailGateModel.ts`, `chapterGateModel.ts`) and `CameraRig` pass-under clearance.
 */
export const GATE_CLEARANCE_SPECS: GateClearanceSpecs = {
  defaultHalfSpanM: 10.0,
  minHalfSpanM: 6.2,
  maxHalfSpanM: 13.2,
  postInsetFromCorridorM: 2.8,
  beamY: 10.8,
  logRadiusM: 0.96,
  hangingSignPivotDropM: 2.14,
  hangingSignHeightM: 2.64,
  hangingSignScaleDivisorM: 7.5,
  hangingSignScaleMin: 1.0,
  hangingSignScaleMax: 1.35,
  cameraClearanceMarginM: 0.95,
  cameraMinClearY: 3.6,
};

export function computeGateHalfSpanM(gateHalfWidth?: number): number {
  return gateHalfWidth !== undefined && Number.isFinite(gateHalfWidth)
    ? clamp(
        gateHalfWidth - GATE_CLEARANCE_SPECS.postInsetFromCorridorM,
        GATE_CLEARANCE_SPECS.minHalfSpanM,
        GATE_CLEARANCE_SPECS.maxHalfSpanM,
      )
    : GATE_CLEARANCE_SPECS.defaultHalfSpanM;
}

export function computeGateHangingSignScale(halfSpanM: number): number {
  return clamp(
    halfSpanM / GATE_CLEARANCE_SPECS.hangingSignScaleDivisorM,
    GATE_CLEARANCE_SPECS.hangingSignScaleMin,
    GATE_CLEARANCE_SPECS.hangingSignScaleMax,
  );
}

export function computeGateCameraClearHeightM(halfSpanM: number): number {
  const signScale = computeGateHangingSignScale(halfSpanM);
  const pivotY = GATE_CLEARANCE_SPECS.beamY - GATE_CLEARANCE_SPECS.logRadiusM;
  const signBottomDrop =
    (GATE_CLEARANCE_SPECS.hangingSignPivotDropM +
      GATE_CLEARANCE_SPECS.hangingSignHeightM * 0.5) *
    signScale;
  return Math.max(
    GATE_CLEARANCE_SPECS.cameraMinClearY,
    pivotY - signBottomDrop - GATE_CLEARANCE_SPECS.cameraClearanceMarginM,
  );
}

export interface GateUprightColliderSpecs {
  readonly trailGate: LandmarkColliderSpec;
  readonly chapterGate: LandmarkColliderSpec;
}

/**
 * Shared gate upright OBB colliders matching procedural post bases in `trailGateModel.ts`
 * and `chapterGateModel.ts`. Both use local stand-up recovery and lateral-only camera clearance.
 */
export const GATE_UPRIGHT_COLLIDER_SPECS: GateUprightColliderSpecs = {
  trailGate: {
    id: 'gate_upright_trail',
    shape: 'box',
    halfWidth: 0.81,
    halfDepth: 0.72,
    height: 10.64,
    skirtDepth: 2.4,
    recoveryMode: 'local',
    cameraLiftOver: false,
    impact: {
      effect: 'wipeout',
      presentsDropped: 'all',
      speedRetention: 0,
    },
  },
  chapterGate: {
    id: 'gate_upright_chapter',
    shape: 'box',
    halfWidth: 1.15,
    halfDepth: 1.1,
    height: 10.8,
    skirtDepth: 2.4,
    recoveryMode: 'local',
    cameraLiftOver: false,
    impact: {
      effect: 'wipeout',
      presentsDropped: 'all',
      speedRetention: 0,
    },
  },
};

export interface ScenerySpawnSpecs {
  readonly pisteWeightMax: number;
  readonly minNormalY: number;
  readonly onPisteTreeBaseHeightM: number;
}

export const SCENERY_SPAWN_SPECS: ScenerySpawnSpecs = {
  pisteWeightMax: 0.15,
  minNormalY: 0.78,
  onPisteTreeBaseHeightM: 6.8,
};

export function computeMaxSceneryCanopyHeightM(
  rules: readonly SceneryTierRule[] = DEFAULT_SCENERY_TIER_RULES,
): number {
  let maxH = 0;
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]!;
    if (rule.layer !== 'canopy') continue;
    const h = rule.heightRange[1];
    if (h > maxH) maxH = h;
  }
  return maxH;
}

export interface CameraCanopyClearanceSpecs {
  readonly canopyTopOffsetM: number;
  readonly offPisteRampStartWeight: number;
  readonly offPisteRampEndWeight: number;
  readonly offPisteMinNormalY: number;
}

export const CAMERA_CANOPY_CLEARANCE_SPECS: CameraCanopyClearanceSpecs = {
  canopyTopOffsetM: Math.max(9.8, computeMaxSceneryCanopyHeightM() + 0.3),
  offPisteRampStartWeight: SCENERY_SPAWN_SPECS.pisteWeightMax + 0.2,
  offPisteRampEndWeight: Math.max(0.05, SCENERY_SPAWN_SPECS.pisteWeightMax - 0.1),
  offPisteMinNormalY: Math.max(0.5, SCENERY_SPAWN_SPECS.minNormalY - 0.07),
};

export interface CameraStructureClearanceSpecs {
  readonly softHorizMarginM: number;
  readonly softTopMarginM: number;
  readonly hardHorizMarginM: number;
  readonly hardTopMarginM: number;
  readonly faceHysteresisM: number;
  readonly matchEpsM: number;
  readonly sightlineRadiusPadM: number;
  readonly liftTopMarginM: number;
}

export const CAMERA_STRUCTURE_CLEARANCE_SPECS: CameraStructureClearanceSpecs = {
  softHorizMarginM: 1.45,
  softTopMarginM: 1.25,
  hardHorizMarginM: 0.95,
  hardTopMarginM: 0.85,
  faceHysteresisM: 0.45,
  matchEpsM: 0.25,
  sightlineRadiusPadM: 1.4,
  liftTopMarginM: 1.35,
};

export interface CameraHazardClearanceSpecs {
  readonly minLiftHeightM: number;
  readonly defaultRadiusPadM: number;
  readonly defaultTopMarginM: number;
}

export const CAMERA_HAZARD_CLEARANCE_SPECS: CameraHazardClearanceSpecs = {
  minLiftHeightM: 1.2,
  defaultRadiusPadM: 0.6,
  defaultTopMarginM: 0.95,
};

export interface HazardCameraEnvelopeOut {
  radius: number;
  height: number;
  topMarginM: number;
}

/**
 * Resolves the zero-alloc visual sightline envelope for a hazard instance, falling back to
 * collider bounds plus default margins when `def.cameraBounds` is not authored.
 */
export function resolveHazardCameraEnvelope(
  def: HazardDef | undefined,
  colliderRadius: number,
  colliderHeight: number,
  instanceScale: number,
  out: HazardCameraEnvelopeOut,
): HazardCameraEnvelopeOut {
  const bounds = def?.cameraBounds;
  if (!bounds) {
    out.radius = colliderRadius + CAMERA_HAZARD_CLEARANCE_SPECS.defaultRadiusPadM;
    out.height = colliderHeight;
    out.topMarginM = CAMERA_HAZARD_CLEARANCE_SPECS.defaultTopMarginM;
    return out;
  }

  const topMarginM =
    bounds.topMarginM !== undefined
      ? bounds.topMarginM
      : CAMERA_HAZARD_CLEARANCE_SPECS.defaultTopMarginM;
  if (bounds.scaleMode === 'instance') {
    const scale = instanceScale > 0 ? instanceScale : 1;
    out.radius = Math.max(colliderRadius, bounds.radius * scale);
    out.height = Math.max(colliderHeight, bounds.height * scale);
  } else {
    out.radius = Math.max(
      colliderRadius + CAMERA_HAZARD_CLEARANCE_SPECS.defaultRadiusPadM,
      bounds.radius,
    );
    out.height = Math.max(colliderHeight, bounds.height);
  }
  out.topMarginM = topMarginM;
  return out;
}

export interface BridgePortalClearanceSpecs {
  readonly portalZOffsetFromEndM: number;
  readonly lintelUndersideY: number;
  readonly roofPeakY: number;
  readonly clearInnerHalfWidthM: number;
  readonly cameraClearY: number;
}

export const BRIDGE_PORTAL_CLEARANCE_SPECS: BridgePortalClearanceSpecs = {
  portalZOffsetFromEndM: 0.8,
  lintelUndersideY: 5.55,
  roofPeakY: 8.05,
  clearInnerHalfWidthM: 2.35,
  cameraClearY: 4.35,
};
