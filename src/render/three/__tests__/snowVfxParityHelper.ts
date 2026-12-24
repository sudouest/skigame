import type * as THREE from 'three';
import { clamp, lerp, smootherstep } from '../../../core/math';
import {
  SNOW_SPRITE_UV_RECTS,
  type SnowGpuStreakUniforms,
  type SnowSpriteUvRect,
  type SnowVfx,
} from '../snowVfx';

const BOX_W = 36;
const BOX_H = 18;
const BOX_D = 36;
const INV_BOX_W = 1 / BOX_W;
const INV_BOX_H = 1 / BOX_H;
const INV_BOX_D = 1 / BOX_D;

function wrapModuloFast(val: number, span: number, half: number, invSpan: number): number {
  return val - span * Math.floor((val + half) * invSpan);
}

export interface EvaluatedSnowStreak {
  worldX: number;
  worldY: number;
  worldZ: number;
  axX: [number, number, number];
  axY: [number, number, number];
  axZ: [number, number, number];
  sx: number;
  sy: number;
  uOffset: number;
  vOffset: number;
  uScale: number;
  vScale: number;
  tintR: number;
  tintG: number;
  tintB: number;
  alpha: number;
}

/**
 * Pure test-only CPU reference mirror of Option C's GPU toroidal snow-streak vertex shader.
 * Lives exclusively under `__tests__/` so zero test-only code ships in production bundles.
 */
export function evaluateSnowStreakParticle(
  initLx: number,
  initLy: number,
  initLz: number,
  fallSpeed: number,
  sizeScale: number,
  phase: number,
  flutterFreq: number,
  spinSpeed: number,
  kindRand: number,
  u: SnowGpuStreakUniforms,
): EvaluatedSnowStreak {
  const halfW = BOX_W * 0.5;
  const halfH = BOX_H * 0.5;
  const halfD = BOX_D * 0.5;
  const simT = u.uTime.value;
  const flutterAmp = u.uFlutterAmp.value;
  const ph = simT * flutterFreq + phase;

  const flutterVx = Math.cos(ph) * flutterAmp;
  const flutterVy = Math.sin(ph * 1.17 + 0.5) * flutterAmp * 0.25;
  const flutterVz = Math.sin(ph * 0.83 + 1.3) * flutterAmp;

  const flutterDispX = Math.sin(ph) * (flutterAmp / flutterFreq);
  const flutterDispY = -Math.cos(ph * 1.17 + 0.5) * ((flutterAmp * 0.25) / (flutterFreq * 1.17));
  const flutterDispZ = -Math.cos(ph * 0.83 + 1.3) * (flutterAmp / (flutterFreq * 0.83));

  const relX = wrapModuloFast(
    initLx + u.uRelDrift.value.x + flutterDispX,
    BOX_W,
    halfW,
    INV_BOX_W,
  );
  const relY = wrapModuloFast(
    initLy + u.uRelDrift.value.y - fallSpeed * u.uFallAccumY.value + flutterDispY,
    BOX_H,
    halfH,
    INV_BOX_H,
  );
  const relZ = wrapModuloFast(
    initLz + u.uRelDrift.value.z + flutterDispZ,
    BOX_D,
    halfD,
    INV_BOX_D,
  );

  const wx = u.uCenterPos.value.x + relX;
  const wy = u.uCenterPos.value.y + relY;
  const wz = u.uCenterPos.value.z + relZ;

  const toCamX = u.uCamPos.value.x - wx;
  const toCamY = u.uCamPos.value.y - wy;
  const toCamZ = u.uCamPos.value.z - wz;
  const dist = Math.sqrt(toCamX * toCamX + toCamY * toCamY + toCamZ * toCamZ);
  let axZx: number;
  let axZy: number;
  let axZz: number;
  if (dist > 1e-4) {
    const invD = 1 / dist;
    axZx = toCamX * invD;
    axZy = toCamY * invD;
    axZz = toCamZ * invD;
  } else {
    axZx = -u.uCamFwd.value.x;
    axZy = -u.uCamFwd.value.y;
    axZz = -u.uCamFwd.value.z;
  }

  const edgeNorm = Math.max(Math.abs(relX) / halfW, Math.abs(relY) / halfH, Math.abs(relZ) / halfD);
  const boxFade = 1 - smootherstep(0.74, 1.0, edgeNorm);
  const nearFade = smootherstep(2.0, 4.4, dist);
  const farFade = 1 - smootherstep(22.0, 32.0, dist);
  const fogArg = u.uFogDensity.value * dist * 0.72;
  const fogFade = Math.exp(-(fogArg * fogArg));

  const pvx = u.uBaseWind.value.x + flutterVx;
  const pvy = u.uBaseWind.value.y - fallSpeed * u.uFallMult.value + flutterVy;
  const pvz = u.uBaseWind.value.z + flutterVz;
  const relVx = pvx - u.uCamVel.value.x;
  const relVy = pvy - u.uCamVel.value.y;
  const relVz = pvz - u.uCamVel.value.z;
  const relDotZ = relVx * axZx + relVy * axZy + relVz * axZz;
  const projVx = relVx - axZx * relDotZ;
  const projVy = relVy - axZy * relDotZ;
  const projVz = relVz - axZz * relDotZ;
  const screenSpeed = Math.sqrt(projVx * projVx + projVy * projVy + projVz * projVz);

  const styleNum = u.uStyle.value;
  const portraitScale = u.uPortraitScale.value;
  const blizzardDim = u.uBlizzardDim.value;
  const whiteout = u.uWhiteout.value;

  let rect: SnowSpriteUvRect;
  let baseW: number;
  let stretch: number;
  let cr: number;
  let cg: number;
  let cb: number;
  let twinkle = 1;
  let particleAlphaScale = 1;

  if (styleNum < 0.5) {
    if (kindRand < 0.8) {
      rect = SNOW_SPRITE_UV_RECTS.starGlint;
      baseW = 0.28 * sizeScale * portraitScale;
      stretch = 1 + clamp((screenSpeed - 14.0) * 0.035, 0, 1.15);
      cr = 1.0;
      cg = 0.94;
      cb = 0.72;
      twinkle = 0.775 + 0.225 * Math.sin(simT * (flutterFreq * 1.8) + phase);
    } else {
      rect = SNOW_SPRITE_UV_RECTS.snowPuff;
      baseW = 0.135 * sizeScale * portraitScale;
      stretch = 1 + clamp((screenSpeed - 14.0) * 0.03, 0, 1.1);
      cr = 0.99;
      cg = 0.99;
      cb = 1.0;
      particleAlphaScale = 0.8;
    }
  } else if (styleNum < 1.5) {
    if (kindRand < 0.48) {
      rect = SNOW_SPRITE_UV_RECTS.snowflake;
      baseW = 0.205 * sizeScale * portraitScale;
      stretch = 1 + clamp((screenSpeed - 7.0) * 0.045, 0, 1.5);
      cr = 0.95;
      cg = 0.98;
      cb = 1.0;
    } else if (kindRand < 0.88) {
      rect = SNOW_SPRITE_UV_RECTS.snowPuff;
      baseW = 0.17 * sizeScale * portraitScale;
      stretch = 1 + clamp((screenSpeed - 5.5) * 0.06, 0, 1.75);
      cr = 0.93;
      cg = 0.97;
      cb = 1.0;
    } else {
      rect = SNOW_SPRITE_UV_RECTS.starGlint;
      baseW = 0.145 * sizeScale * portraitScale;
      stretch = 1.08 + clamp((screenSpeed - 4.0) * 0.08, 0, 2.2);
      cr = 0.9;
      cg = 0.96;
      cb = 1.0;
      twinkle = 0.725 + 0.275 * Math.sin(simT * 3.1 + phase);
    }
  } else {
    if (kindRand < 0.62) {
      rect = SNOW_SPRITE_UV_RECTS.snowPuff;
      baseW = 0.17 * sizeScale * portraitScale;
      stretch = 1.15 + clamp(screenSpeed * 0.095 + blizzardDim * 0.65 + whiteout * 1.0, 0, 2.9);
      cr = 0.94;
      cg = 0.97;
      cb = 1.0;
    } else if (kindRand < 0.86) {
      rect = SNOW_SPRITE_UV_RECTS.snowflake;
      baseW = 0.175 * sizeScale * portraitScale;
      stretch = 1.15 + clamp(screenSpeed * 0.09 + blizzardDim * 0.6 + whiteout * 0.9, 0, 2.5);
      cr = 0.96;
      cg = 0.99;
      cb = 1.0;
      particleAlphaScale = 0.94;
    } else {
      rect = SNOW_SPRITE_UV_RECTS.starGlint;
      baseW = 0.125 * sizeScale * portraitScale;
      stretch = 1.4 + clamp(screenSpeed * 0.145 + blizzardDim * 0.9 + whiteout * 1.3, 0, 3.8);
      cr = 0.92;
      cg = 0.97;
      cb = 1.0;
      particleAlphaScale = 0.96;
    }
  }

  const upDotZ = u.uCamUp.value.x * axZx + u.uCamUp.value.y * axZy + u.uCamUp.value.z * axZz;
  let baseUpX = u.uCamUp.value.x - axZx * upDotZ;
  let baseUpY = u.uCamUp.value.y - axZy * upDotZ;
  let baseUpZ = u.uCamUp.value.z - axZz * upDotZ;
  let baseUpLen = Math.sqrt(baseUpX * baseUpX + baseUpY * baseUpY + baseUpZ * baseUpZ);
  if (baseUpLen < 1e-4) {
    const rightDotZ =
      u.uCamRight.value.x * axZx + u.uCamRight.value.y * axZy + u.uCamRight.value.z * axZz;
    baseUpX = u.uCamRight.value.x - axZx * rightDotZ;
    baseUpY = u.uCamRight.value.y - axZy * rightDotZ;
    baseUpZ = u.uCamRight.value.z - axZz * rightDotZ;
    baseUpLen = Math.max(Math.sqrt(baseUpX * baseUpX + baseUpY * baseUpY + baseUpZ * baseUpZ), 1e-4);
  }
  baseUpX /= baseUpLen;
  baseUpY /= baseUpLen;
  baseUpZ /= baseUpLen;

  const planeRX = baseUpY * axZz - baseUpZ * axZy;
  const planeRY = baseUpZ * axZx - baseUpX * axZz;
  const planeRZ = baseUpX * axZy - baseUpY * axZx;

  const spin = phase + simT * spinSpeed;
  const cosS = Math.cos(spin);
  const sinS = Math.sin(spin);
  const spinUpX = baseUpX * cosS + planeRX * sinS;
  const spinUpY = baseUpY * cosS + planeRY * sinS;
  const spinUpZ = baseUpZ * cosS + planeRZ * sinS;

  let axYx = spinUpX;
  let axYy = spinUpY;
  let axYz = spinUpZ;
  if (screenSpeed > 0.15) {
    const invSpd = 1 / screenSpeed;
    const velUpX = projVx * invSpd;
    const velUpY = projVy * invSpd;
    const velUpZ = projVz * invSpd;
    const alignBlend = styleNum > 1.5 ? 0.92 : smootherstep(1.06, 1.48, stretch);
    if (alignBlend >= 0.999) {
      axYx = velUpX;
      axYy = velUpY;
      axYz = velUpZ;
    } else if (alignBlend > 0.001) {
      const sgn = spinUpX * velUpX + spinUpY * velUpY + spinUpZ * velUpZ < 0 ? -1 : 1;
      axYx = lerp(spinUpX * sgn, velUpX, alignBlend);
      axYy = lerp(spinUpY * sgn, velUpY, alignBlend);
      axYz = lerp(spinUpZ * sgn, velUpZ, alignBlend);
      const lenY = Math.max(Math.sqrt(axYx * axYx + axYy * axYy + axYz * axYz), 1e-4);
      axYx /= lenY;
      axYy /= lenY;
      axYz /= lenY;
    }
  }

  let axXx = axYy * axZz - axYz * axZy;
  let axXy = axYz * axZx - axYx * axZz;
  let axXz = axYx * axZy - axYy * axZx;
  const lenX = Math.sqrt(axXx * axXx + axXy * axXy + axXz * axXz);
  if (lenX > 1e-5) {
    axXx /= lenX;
    axXy /= lenX;
    axXz /= lenX;
  } else {
    axXx = planeRX;
    axXy = planeRY;
    axXz = planeRZ;
  }
  axYx = axZy * axXz - axZz * axXy;
  axYy = axZz * axXx - axZx * axXz;
  axYz = axZx * axXy - axZy * axXx;

  const streakSoften = 1 - clamp((stretch - 2.2) * 0.08, 0, 0.22);
  const alpha = clamp(
    u.uStyleAlpha.value *
      particleAlphaScale *
      boxFade *
      nearFade *
      farFade *
      fogFade *
      twinkle *
      streakSoften,
    0,
    1,
  );

  return {
    worldX: wx,
    worldY: wy,
    worldZ: wz,
    axX: [axXx, axXy, axXz],
    axY: [axYx, axYy, axYz],
    axZ: [axZx, axZy, axZz],
    sx: baseW,
    sy: baseW * stretch,
    uOffset: rect.uOffset,
    vOffset: rect.vOffset,
    uScale: rect.uScale,
    vScale: rect.vScale,
    tintR: cr,
    tintG: cg,
    tintB: cb,
    alpha,
  };
}

/**
 * Evaluates particle `index` directly from `SnowVfx`'s static GPU seed attributes and uniforms.
 */
export function evaluateSnowVfxStreakRef(snowVfx: SnowVfx, index: number): EvaluatedSnowStreak {
  const geo = snowVfx.instancedMesh.geometry;
  const seed0 = geo.getAttribute('aParticleSeed0') as THREE.InstancedBufferAttribute;
  const seed1 = geo.getAttribute('aParticleSeed1') as THREE.InstancedBufferAttribute;
  const kind = geo.getAttribute('aParticleKind') as THREE.InstancedBufferAttribute;
  return evaluateSnowStreakParticle(
    seed0.getX(index),
    seed0.getY(index),
    seed0.getZ(index),
    seed0.getW(index),
    seed1.getX(index),
    seed1.getY(index),
    seed1.getZ(index),
    seed1.getW(index),
    kind.getX(index),
    snowVfx.snowGpuUniforms,
  );
}
