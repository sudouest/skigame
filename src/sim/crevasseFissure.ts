import { clamp, lerp, smootherstep, smoothstep } from '../core/math';
import type { SpineCrevasseCutoutView } from './terrainContracts';

// Snapshot imported math helpers to module-local consts so Vite SSR
// avoids live ESM getter lookups inside terrain hot loops.
const _clamp = clamp;
const _lerp = lerp;
const _smootherstep = smootherstep;
const _smoothstep = smoothstep;

export const CREVASSE_LATERAL_EXTENT_M = 74.0;
export const CREVASSE_MAX_DEPTH_M = 32.0;
export const CREVASSE_WIPEOUT_DEPTH_M = 9.5;
export const CREVASSE_JUMP_LEAD_INSET_M = 1.05;

export interface MutableCrevasseCutout extends SpineCrevasseCutoutView {
  originX: number;
  originY: number;
  originZ: number;
  boundsMinX: number;
  boundsMaxX: number;
  boundsMinZ: number;
  boundsMaxZ: number;
}

export interface CrevasseEvalOut {
  heightY: number;
  wallMask: number;
  surfacePisteMask: number;
  crevasseIceWeight: number;
  inChasmZone: boolean;
  chasmWipeoutDepth: number;
}

export interface CrevasseLipsOut {
  dsLead: number;
  dsExit: number;
  flankU: number;
  bridgeLock: number;
  widthScale: number;
}

export function createCrevasseEvalOut(): CrevasseEvalOut {
  return {
    heightY: 0,
    wallMask: 0,
    surfacePisteMask: 1,
    crevasseIceWeight: 0,
    inChasmZone: false,
    chasmWipeoutDepth: 0,
  };
}

export function createCrevasseLipsOut(): CrevasseLipsOut {
  return {
    dsLead: 0,
    dsExit: 0,
    flankU: 0,
    bridgeLock: 0,
    widthScale: 1,
  };
}

const lipsScratch: CrevasseLipsOut = createCrevasseLipsOut();

/** Zero-mean C^1-smoothed sharp angular triangle wave in ~[-1, +1] for fractured ice rims & flutes. */
function softTri(u: number): number {
  const f = u - Math.floor(u) - 0.5;
  return 1.14 * (1 - 4 * Math.sqrt(f * f + 0.004)) + 0.14;
}

/**
 * Builds a world-anchored cross-cutting glacial crevasse descriptor centered at the
 * bridge gorge midpoint frame (`midS`).
 */
export function buildCrevasseCutout(
  originX: number,
  originY: number,
  originZ: number,
  yawRad: number,
  pitchRad: number,
  halfSpanS: number,
  pisteHalfWidth: number,
  bridgeOffsetX: number,
  jumpOffsetX: number,
  phaseA: number,
  phaseB: number,
  phaseC: number,
  phaseD: number,
): MutableCrevasseCutout {
  const fwdX = -Math.sin(yawRad);
  const fwdZ = -Math.cos(yawRad);
  const rightX = Math.cos(yawRad);
  const rightZ = -Math.sin(yawRad);
  const pitchSlope = Math.tan(_clamp(pitchRad, -1.2, 1.2));

  const padS = halfSpanS + 18;
  const padX = CREVASSE_LATERAL_EXTENT_M + 4;
  const extX = Math.abs(fwdX) * padS + Math.abs(rightX) * padX;
  const extZ = Math.abs(fwdZ) * padS + Math.abs(rightZ) * padX;

  return {
    originX,
    originY,
    originZ,
    fwdX,
    fwdZ,
    rightX,
    rightZ,
    pitchSlope,
    halfSpanS,
    pisteHalfWidth,
    bridgeOffsetX,
    jumpX: jumpOffsetX,
    lateralExtentM: CREVASSE_LATERAL_EXTENT_M,
    phaseA,
    phaseB,
    phaseC,
    phaseD,
    boundsMinX: originX - extX,
    boundsMaxX: originX + extX,
    boundsMinZ: originZ - extZ,
    boundsMaxZ: originZ + extZ,
  };
}

export function rebaseCrevasseCutout(
  c: MutableCrevasseCutout,
  dx: number,
  dy: number,
  dz: number,
): void {
  c.originX -= dx;
  c.originY -= dy;
  c.originZ -= dz;
  c.boundsMinX -= dx;
  c.boundsMaxX -= dx;
  c.boundsMinZ -= dz;
  c.boundsMaxZ -= dz;
}

/**
 * Evaluates jagged meandering leading/exit fracture rim offsets (along `fwd` relative
 * to `midS`) at signed lateral offset `dx`. Locks rims snugly around the bridge abutment
 * and alternate jump kicker footprints while fracturing aggressively into both flanks.
 */
export function evaluateCrevasseLipsAtX(
  c: SpineCrevasseCutoutView,
  dx: number,
  out: CrevasseLipsOut,
): void {
  const absDx = Math.abs(dx);
  const flankU = _clamp(
    Math.max(0, absDx - c.pisteHalfWidth) / Math.max(1, c.lateralExtentM - c.pisteHalfWidth),
    0,
    1,
  );
  const widthScale = 1 - _smootherstep(0.10, 0.96, flankU) * 0.86;
  const bridgeLock = Number.isFinite(c.bridgeOffsetX)
    ? 1 - _smoothstep(2.8, 5.8, Math.abs(dx - c.bridgeOffsetX))
    : 0;
  const jumpLock = Number.isFinite(c.jumpX)
    ? 1 - _smoothstep(2.4, 5.0, Math.abs(dx - c.jumpX))
    : 0;
  const anchorLock = bridgeLock > jumpLock ? bridgeLock : jumpLock;

  const flankFactor = _smoothstep(c.pisteHalfWidth * 0.65, c.pisteHalfWidth + 18, absDx);
  const meander =
    (2.4 * Math.sin(dx * 0.065 + c.phaseA) + 1.4 * Math.cos(dx * 0.135 - c.phaseB)) *
    (0.18 + 0.82 * flankFactor) *
    (1 - anchorLock);

  const jagAmp = (1 - anchorLock * 0.90) * (0.45 + 0.55 * widthScale);
  const jagLead =
    (2.1 * softTri(dx * 0.078 + c.phaseA * 0.16) +
      1.15 * softTri(dx * 0.185 - c.phaseB * 0.21) +
      0.52 * softTri(dx * 0.37 + c.phaseC * 0.19)) *
    jagAmp;
  const jagExit =
    (2.1 * softTri(dx * 0.083 - c.phaseC * 0.17) +
      1.15 * softTri(dx * 0.195 + c.phaseD * 0.23) +
      0.52 * softTri(dx * 0.39 - c.phaseA * 0.15)) *
    jagAmp;

  const halfW = c.halfSpanS * widthScale;
  let dsLead = meander - halfW + 0.55 + jagLead;
  let dsExit = meander + halfW - 0.55 + jagExit;
  if (jumpLock > 0.01) {
    const minJumpLead = -c.halfSpanS + CREVASSE_JUMP_LEAD_INSET_M;
    dsLead = _lerp(dsLead, dsLead > minJumpLead ? dsLead : minJumpLead, jumpLock);
  }
  if (dsExit - dsLead < 3.0) {
    const m = 0.5 * (dsLead + dsExit);
    dsLead = m - 1.5;
    dsExit = m + 1.5;
  }

  out.dsLead = dsLead;
  out.dsExit = dsExit;
  out.flankU = flankU;
  out.bridgeLock = bridgeLock;
  out.widthScale = widthScale;
}

/**
 * Returns `true` when world XZ lies inside the crevasse cutout lips expanded by `lipPadM`.
 * Zero-allocation; reuses module-private `lipsScratch`.
 */
export function isPointAtCrevasseCutout(
  c: SpineCrevasseCutoutView,
  wx: number,
  wz: number,
  lipPadM = 3.0,
): boolean {
  if (
    wx < c.boundsMinX - lipPadM ||
    wx > c.boundsMaxX + lipPadM ||
    wz < c.boundsMinZ - lipPadM ||
    wz > c.boundsMaxZ + lipPadM
  ) {
    return false;
  }
  const rx = wx - c.originX;
  const rz = wz - c.originZ;
  const dx = rx * c.rightX + rz * c.rightZ;
  if (Math.abs(dx) >= c.lateralExtentM) {
    return false;
  }
  const ds = rx * c.fwdX + rz * c.fwdZ;
  evaluateCrevasseLipsAtX(c, dx, lipsScratch);
  return ds >= lipsScratch.dsLead - lipPadM && ds <= lipsScratch.dsExit + lipPadM;
}

/**
 * Carves the deep V-throated, vertically fluted glacial crevasse fissure directly into
 * `baseTerrainY` across both the piste and flanking mountainsides (suppressed smoothly
 * across foreign sibling pistes via `foreignPisteW`).
 */
export function evaluateCrevasseCutout(
  c: SpineCrevasseCutoutView,
  wx: number,
  wz: number,
  baseTerrainY: number,
  foreignPisteW: number,
  out: CrevasseEvalOut,
): boolean {
  if (
    wx < c.boundsMinX ||
    wx > c.boundsMaxX ||
    wz < c.boundsMinZ ||
    wz > c.boundsMaxZ
  ) {
    return false;
  }

  const rx = wx - c.originX;
  const rz = wz - c.originZ;
  const dx = rx * c.rightX + rz * c.rightZ;
  if (Math.abs(dx) >= c.lateralExtentM) {
    return false;
  }
  const ds = rx * c.fwdX + rz * c.fwdZ;

  evaluateCrevasseLipsAtX(c, dx, lipsScratch);
  const dsLead = lipsScratch.dsLead;
  const dsExit = lipsScratch.dsExit;
  const flankU = lipsScratch.flankU;
  const bridgeLock = lipsScratch.bridgeLock;

  const dFromLead = ds - dsLead;
  const dFromExit = dsExit - ds;
  const dEdge = dFromLead < dFromExit ? dFromLead : dFromExit;
  const localSpineY = c.originY + ds * c.pitchSlope;
  const elevAboveSpine = baseTerrainY - localSpineY;
  const flankWallRamp =
    _smoothstep(c.pisteHalfWidth + 0.5, c.pisteHalfWidth + 5.0, Math.abs(dx)) *
    _smoothstep(0.8, 3.2, elevAboveSpine);
  const outerCutoff = flankWallRamp > 1e-4 ? -4.8 : -1.6;
  if (dEdge <= outerCutoff) {
    return false;
  }

  const lateralDepthFade = 1 - _smootherstep(0.68, 1.0, flankU);
  const foreignGuard = 1 - _clamp(foreignPisteW, 0, 1);
  if (lateralDepthFade * foreignGuard <= 1e-5) {
    return false;
  }

  if (dEdge <= 0) {
    const inRim = dEdge > -0.45 && lateralDepthFade > 0.05 && foreignGuard > 0.5;
    const flankFrostW =
      flankWallRamp > 1e-4
        ? _clamp(_smoothstep(-4.4, 0.0, dEdge) * 0.44 * flankWallRamp * lateralDepthFade * foreignGuard, 0, 1)
        : 0;
    if (!inRim && flankFrostW <= 1e-4) {
      return false;
    }
    out.heightY = baseTerrainY;
    out.wallMask = 0;
    out.surfacePisteMask = 1;
    out.crevasseIceWeight = flankFrostW;
    out.inChasmZone = inRim;
    out.chasmWipeoutDepth = 0;
    return true;
  }

  const localSpan = dsExit - dsLead;
  const uAcross = _clamp(dFromLead / localSpan, 0, 1);
  const uThroat =
    0.5 + 0.08 * Math.sin(dx * 0.14 + c.phaseB) + 0.05 * softTri(dx * 0.29 - c.phaseC);
  const wallT =
    uAcross <= uThroat
      ? uAcross / Math.max(0.15, uThroat)
      : (1 - uAcross) / Math.max(0.15, 1 - uThroat);

  const fluteEnv = _smoothstep(0.6, 2.4, dEdge) * (1 - _smoothstep(0.68, 0.96, wallT));
  const sidePhase1 = uAcross < uThroat ? c.phaseA : c.phaseB;
  const sidePhase2 = uAcross < uThroat ? c.phaseC : c.phaseD;
  const fluteRib =
    (0.40 * softTri(dx * 0.31 + sidePhase1) + 0.25 * softTri(dx * 0.62 - sidePhase2)) *
    fluteEnv *
    (1 - bridgeLock * 0.85);
  const dEff = dEdge + fluteRib * 0.65 > 0 ? dEdge + fluteRib * 0.65 : 0;

  const rawTargetDepth = CREVASSE_MAX_DEPTH_M * (0.45 + 0.55 * lateralDepthFade);
  const uncappedAbyssY =
    baseTerrainY < localSpineY - rawTargetDepth ? baseTerrainY : localSpineY - rawTargetDepth;
  const desiredDrop = baseTerrainY - uncappedAbyssY;
  const maxAllowedDrop = Math.min(38.0, localSpan * 1.35);
  const actualDrop = desiredDrop < maxAllowedDrop ? desiredDrop : maxAllowedDrop;

  const dropScale = actualDrop > 28.0 ? actualDrop / 28.0 : 1.0;
  const dNorm = dEff / dropScale;
  const uWall = dNorm / 2.6;
  const steepWall = 1 - 1 / Math.sqrt(1 + uWall * uWall);
  const throatPlunge = _clamp(1 - Math.sqrt((1 - wallT) * (1 - wallT) + 0.005), 0, 1);
  const baseProfile = 0.56 * steepWall + 0.44 * Math.pow(throatPlunge, 1.25);
  const wallLedge =
    0.008 * Math.sin(baseProfile * 15.0 + fluteRib * 2.2) * fluteEnv * (1 - bridgeLock * 0.9);
  const rawProfile = _clamp(baseProfile + wallLedge, 0, 1);
  const cutMask = _clamp(rawProfile * lateralDepthFade * foreignGuard, 0, 1);

  const carvedY = baseTerrainY - actualDrop * cutMask;
  const snowLipMask = _smoothstep(0.25, 1.35, dEff);
  const flankIceRamp = 0.44 + 0.56 * _smoothstep(0.0, 4.0, dEff);
  const iceWeightCombined = _lerp(snowLipMask, flankIceRamp, flankWallRamp);
  const iceWallMask = _clamp(snowLipMask * lateralDepthFade * foreignGuard, 0, 1);
  const crevasseIceW = _clamp(iceWeightCombined * lateralDepthFade * foreignGuard, 0, 1);
  const dropBelowBase = baseTerrainY - carvedY;

  out.heightY = carvedY;
  out.wallMask = iceWallMask;
  out.surfacePisteMask = 1 - iceWallMask;
  out.crevasseIceWeight = crevasseIceW;
  out.inChasmZone = lateralDepthFade > 0.05 && foreignGuard > 0.5;
  out.chasmWipeoutDepth = out.inChasmZone && dropBelowBase >= 3.5 ? CREVASSE_WIPEOUT_DEPTH_M : 0;
  return true;
}
