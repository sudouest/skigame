import * as THREE from 'three';
import {
  CHARACTER_SCALE_TUNING,
  resolveSkierVisualScale,
  type CharacterScaleTuning,
} from '../../content/visibilityTuning';
import { clamp, clampFinite } from '../../core/math';
import type { SkierPose, SurfaceType } from '../../sim/contracts';
import {
  BillboardParticlePool,
  createSoftPuffTexture,
} from './billboardParticlePool';
import type { GraphicsUtils } from './graphicsUtils';

export const MAX_CARVE_SPRAY_PARTICLES = 384;

const _quat = new THREE.Quaternion();
const _lookMat = new THREE.Matrix4();
const _originVec = new THREE.Vector3(0, 0, 0);
const _targetVec = new THREE.Vector3();
const _upVec = new THREE.Vector3(0, 1, 0);
const _surfaceStyle = {
  r: 1,
  g: 1,
  b: 1,
  sizeMin: 0.22,
  sizeMax: 0.46,
  aspect: 1.0,
  lifeMin: 0.28,
  lifeMax: 0.52,
  drag: 3.0,
  gravScale: 0.75,
  loftMin: 1.8,
  loftMax: 4.0,
  rateMult: 1.0,
};

function carveSizeCurve(t: number): number {
  const popIn = t < 0.15 ? t / 0.15 : 1;
  return popIn * (1.0 - t * t * 0.72);
}

function carveAlphaCurve(t: number): number {
  return (1 - t) * (1 - t * 0.45) * 0.9;
}

/**
 * Pooled instanced carve-spray & touchdown snow-puff particle system (384 quads).
 * Emits surface-tinted particles off the outside ski edge proportional to
 * `speed * (|carveAngleRad| + (braking ? 0.8 : 0))` plus landing bursts,
 * with zero per-frame heap allocations and seamless floating-origin rebase support.
 */
export class CarveSprayVfx {
  readonly instancedMesh: THREE.InstancedMesh;
  readonly puffTexture: THREE.DataTexture;
  readonly px: Float32Array;

  private readonly pool: BillboardParticlePool;
  private readonly scaleTuning: CharacterScaleTuning;

  private emitAccum = 0;
  private boostEmitAccum = 0;
  private trueAirSec = 0;
  private cushionTimeSec = 0;
  private wasGrounded = true;
  private hasPrevPose = false;
  private prevPoleCycle = -1;
  private rngState = 0x9e3779b9;

  constructor(
    gfx: GraphicsUtils,
    scene: THREE.Scene,
    scaleTuning: CharacterScaleTuning = CHARACTER_SCALE_TUNING,
  ) {
    this.scaleTuning = scaleTuning;
    this.puffTexture = createSoftPuffTexture(gfx, {
      name: 'CarveSprayPuffTex',
      size: 32,
      maxAlpha: 255,
      alphaGain: 1.15,
      cache: true,
    });
    this.pool = new BillboardParticlePool(gfx, {
      name: 'CarveSprayPool',
      geoName: 'CarveSprayQuadGeo',
      matName: 'CarveSprayMaterial',
      capacity: MAX_CARVE_SPRAY_PARTICLES,
      texture: this.puffTexture,
      side: THREE.DoubleSide,
      fog: true,
      cacheResources: true,
      prefillAllColors: true,
      enableRoll: true,
      enablePerInstanceAlpha: true,
      enablePerParticleDrag: true,
      customProgramCacheKey: 'carve-spray-particle-v1',
    });
    this.instancedMesh = this.pool.mesh;
    this.px = this.pool.px;
    scene.add(this.instancedMesh);
  }

  private nextRand01(): number {
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return (x >>> 0) / 4294967296;
  }

  private nextRange(min: number, max: number): number {
    return min + (max - min) * this.nextRand01();
  }

  private spawnParticle(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    lifeSec: number,
    size: number,
    aspectRatio: number,
    drag: number,
    gravScale: number,
    r: number,
    g: number,
    b: number,
  ): void {
    this.pool.spawn(
      x,
      y,
      z,
      vx,
      vy,
      vz,
      lifeSec,
      size,
      r,
      g,
      b,
      aspectRatio,
      drag,
      gravScale,
      this.nextRange(0, Math.PI * 2),
      this.nextRange(-7.5, 7.5),
    );
  }

  private fillSurfaceStyle(surfaceType: SurfaceType, dimFactor: number): void {
    const jitter = this.nextRange(0.92, 1.0);
    const out = _surfaceStyle;
    switch (surfaceType) {
      case 'powder': {
        const c = dimFactor * jitter;
        out.r = 0.98 * c;
        out.g = 0.99 * c;
        out.b = 1.0 * c;
        out.sizeMin = 0.34;
        out.sizeMax = 0.68;
        out.aspect = 1.0;
        out.lifeMin = 0.42;
        out.lifeMax = 0.72;
        out.drag = 2.8;
        out.gravScale = 0.45;
        out.loftMin = 2.2;
        out.loftMax = 4.8;
        out.rateMult = 1.35;
        break;
      }
      case 'ice': {
        const spark = this.nextRand01() > 0.35 ? 1.0 : 0.85;
        const c = dimFactor * spark;
        out.r = 0.48 * c;
        out.g = 0.92 * c;
        out.b = 1.0 * c;
        out.sizeMin = 0.14;
        out.sizeMax = 0.28;
        out.aspect = 1.65;
        out.lifeMin = 0.22;
        out.lifeMax = 0.42;
        out.drag = 1.8;
        out.gravScale = 1.15;
        out.loftMin = 2.4;
        out.loftMax = 5.2;
        out.rateMult = 0.95;
        break;
      }
      case 'rock': {
        const warm = this.nextRange(0.75, 1.0);
        const c = dimFactor * warm;
        out.r = 0.62 * c;
        out.g = 0.6 * c;
        out.b = 0.58 * c;
        out.sizeMin = 0.2;
        out.sizeMax = 0.42;
        out.aspect = 1.1;
        out.lifeMin = 0.26;
        out.lifeMax = 0.46;
        out.drag = 3.4;
        out.gravScale = 0.95;
        out.loftMin = 1.6;
        out.loftMax = 3.6;
        out.rateMult = 0.85;
        break;
      }
      case 'packed':
      default: {
        const tint = jitter * dimFactor;
        out.r = 0.92 * tint;
        out.g = 0.97 * tint;
        out.b = 1.0 * tint;
        out.sizeMin = 0.22;
        out.sizeMax = 0.46;
        out.aspect = 1.05;
        out.lifeMin = 0.28;
        out.lifeMax = 0.52;
        out.drag = 3.0;
        out.gravScale = 0.75;
        out.loftMin = 1.8;
        out.loftMax = 4.0;
        out.rateMult = 1.0;
        break;
      }
    }
  }

  update(
    dt: number,
    skierPose: SkierPose,
    surfaceType: SurfaceType,
    blizzardDim = 0,
    camera?: THREE.Camera,
    skierVisualScale?: number,
    speedBoostIntensity = 0,
  ): void {
    const safeDt = clampFinite(dt, 0, 0.1, 0);
    const dim = 1 - clampFinite(blizzardDim, 0, 1, 0) * 0.35;
    const scale =
      skierVisualScale !== undefined && Number.isFinite(skierVisualScale) && skierVisualScale > 0
        ? skierVisualScale
        : resolveSkierVisualScale(1.0, this.scaleTuning);

    const fwdX = -Math.sin(skierPose.headingRad);
    const fwdZ = -Math.cos(skierPose.headingRad);
    const rawRx = Math.cos(skierPose.headingRad);
    const rawRz = -Math.sin(skierPose.headingRad);

    const nx = skierPose.normalX;
    const ny = skierPose.normalY;
    const nz = skierPose.normalZ;
    const invNy = 1 / Math.max(0.35, ny);
    const rawRy = -(rawRx * nx + rawRz * nz) * invNy;
    const rLen = Math.hypot(rawRx, rawRy, rawRz) || 1;
    const rx = rawRx / rLen;
    const ry = rawRy / rLen;
    const rz = rawRz / rLen;

    const style = _surfaceStyle;
    const cw = clampFinite(skierPose.contactWeight, 0, 1, skierPose.grounded ? 1 : 0);

    // Bounded hold-through-cushion true-air tracker (suppresses <0.12 s micro-hop touchdown bursts
    // while keeping genuine powder/ramp landing bursts intact and expiring >=0.25 s skims).
    if (!skierPose.grounded) {
      if (cw < 0.15) {
        this.trueAirSec += safeDt;
        this.cushionTimeSec = 0;
      } else {
        this.cushionTimeSec += safeDt;
        if (this.cushionTimeSec >= 0.25) {
          this.trueAirSec = 0;
        }
      }
    }

    // 1. Touchdown burst when transitioning true airborne -> grounded
    if (this.hasPrevPose && !this.wasGrounded && skierPose.grounded && this.trueAirSec >= 0.12) {
      const impactBoost = clamp(skierPose.speed / 18, 0.55, 1.45);
      const burstCount = Math.round(14 * impactBoost);
      for (let i = 0; i < burstCount; i++) {
        const angle = (i / burstCount) * Math.PI * 2 + this.nextRange(-0.2, 0.2);
        const sideCos = Math.cos(angle);
        const fwdSin = Math.sin(angle);
        const latSpeed = this.nextRange(2.4, 5.4) * impactBoost;
        this.fillSurfaceStyle(surfaceType, dim);
        const edgeSide = (sideCos >= 0 ? 0.24 : -0.24) * scale;
        const fwdOffset = fwdSin * 0.25 * scale;

        this.spawnParticle(
          skierPose.posX + rx * edgeSide + fwdX * fwdOffset,
          skierPose.posY + 0.12 + ry * edgeSide,
          skierPose.posZ + rz * edgeSide + fwdZ * fwdOffset,
          skierPose.velX * 0.2 + rx * sideCos * latSpeed + fwdX * fwdSin * latSpeed * 0.6,
          skierPose.velY * 0.1 + ny * this.nextRange(1.8, 4.0) * impactBoost,
          skierPose.velZ * 0.2 + rz * sideCos * latSpeed + fwdZ * fwdSin * latSpeed * 0.6,
          this.nextRange(style.lifeMin, style.lifeMax) * 1.1,
          this.nextRange(style.sizeMin, style.sizeMax) * 1.15,
          style.aspect,
          style.drag,
          style.gravScale,
          style.r,
          style.g,
          style.b,
        );
      }
    }
    if (skierPose.grounded) {
      this.trueAirSec = 0;
      this.cushionTimeSec = 0;
    }
    this.wasGrounded = skierPose.grounded;
    this.hasPrevPose = true;

    // 2. Continuous outside-ski carve & snowplow spray scaled by snow-bite contactWeight
    if (cw > 0.05 && !skierPose.walking && skierPose.speed > 2.2 && safeDt > 0) {
      const absCarve = Math.abs(skierPose.carveAngleRad);
      const brakeAmt = skierPose.brakeAmount;
      const brakeTerm = brakeAmt * 0.8;
      const intensity = skierPose.speed * (absCarve + brakeTerm);

      if (intensity > 0.6) {
        this.fillSurfaceStyle(surfaceType, dim);
        this.emitAccum += intensity * 8.5 * style.rateMult * cw * safeDt;
        const toSpawn = Math.min(24, Math.floor(this.emitAccum));
        this.emitAccum -= toSpawn;

        for (let i = 0; i < toSpawn; i++) {
          this.fillSurfaceStyle(surfaceType, dim);
          let outSign: number;
          if (brakeAmt > 0.15 && absCarve < 0.12) {
            outSign = (i & 1) === 0 ? -1 : 1;
          } else {
            // Positive carveAngleRad turns right (+right center), spraying snow outward (-right)
            outSign = skierPose.carveAngleRad >= 0 ? -1 : 1;
          }

          const skiOffset = outSign * (0.24 + this.nextRange(0.0, 0.14)) * scale;
          const tailOffset = this.nextRange(-0.15, 0.55) * scale;
          const outwardSpeed =
            (2.2 + clamp(intensity * 0.14, 0, 6.0)) * this.nextRange(0.75, 1.25);
          const loftSpeed =
            this.nextRange(style.loftMin, style.loftMax) * clamp(0.65 + intensity * 0.03, 0.65, 1.5);
          const trailBack = this.nextRange(0.8, 2.4);

          this.spawnParticle(
            skierPose.posX + rx * skiOffset - fwdX * tailOffset,
            skierPose.posY + 0.08 + ry * skiOffset + ny * 0.06,
            skierPose.posZ + rz * skiOffset - fwdZ * tailOffset,
            skierPose.velX * 0.25 + rx * outSign * outwardSpeed - fwdX * trailBack,
            skierPose.velY * 0.15 + ry * outSign * outwardSpeed + ny * loftSpeed,
            skierPose.velZ * 0.25 + rz * outSign * outwardSpeed - fwdZ * trailBack,
            this.nextRange(style.lifeMin, style.lifeMax),
            this.nextRange(style.sizeMin, style.sizeMax),
            style.aspect,
            style.drag,
            style.gravScale,
            style.r,
            style.g,
            style.b,
          );
        }
      } else {
        this.emitAccum = 0;
      }
    } else {
      this.emitAccum = 0;
    }

    // 2b. Trailing warm sun-gold / frost-cream breeze wisps while riding a tailwind speed patch
    const boost = clampFinite(speedBoostIntensity, 0, 1, 0);
    if (boost > 0.25 && cw > 0.05 && !skierPose.walking && safeDt > 0) {
      const wispDim = 1 - clampFinite(blizzardDim, 0, 1, 0) * 0.22;
      this.boostEmitAccum += (10 + boost * 14) * cw * safeDt;
      const toSpawn = Math.min(6, Math.floor(this.boostEmitAccum));
      this.boostEmitAccum -= toSpawn;

      for (let i = 0; i < toSpawn; i++) {
        const side = (i & 1) === 0 ? -1 : 1;
        const skiOff = side * this.nextRange(0.18, 0.34) * scale;
        const tailOff = this.nextRange(0.12, 0.48) * scale;
        const isCream = this.nextRand01() > 0.62;
        const shade = this.nextRange(0.92, 1.0) * wispDim;
        const pr = 1.0 * shade;
        const pg = (isCream ? 0.96 : 0.83) * shade;
        const pb = (isCream ? 0.82 : 0.36) * shade;
        const outVel = this.nextRange(0.6, 1.9);
        const backVel = this.nextRange(1.2, 3.0);

        this.spawnParticle(
          skierPose.posX + rx * skiOff - fwdX * tailOff,
          skierPose.posY + 0.14 + ry * skiOff + ny * this.nextRange(0.04, 0.22),
          skierPose.posZ + rz * skiOff - fwdZ * tailOff,
          skierPose.velX * 0.22 + rx * side * outVel - fwdX * backVel,
          skierPose.velY * 0.12 + ry * side * outVel + ny * this.nextRange(0.6, 1.5),
          skierPose.velZ * 0.22 + rz * side * outVel - fwdZ * backVel,
          this.nextRange(0.28, 0.48),
          this.nextRange(0.24, 0.44),
          1.28,
          2.6,
          0.14,
          pr,
          pg,
          pb,
        );
      }
    } else {
      this.boostEmitAccum = 0;
    }

    // 2c. Pole-plant snow puffs on each poling stroke boundary
    if (skierPose.poling && cw > 0.2 && !skierPose.walking && surfaceType !== 'rock' && safeDt > 0) {
      const cycle = Math.floor((skierPose.polingPhaseRad + Math.PI * 0.25) / (Math.PI * 2));
      if (this.prevPoleCycle >= 0 && cycle > this.prevPoleCycle) {
        this.fillSurfaceStyle(surfaceType, dim);
        const latOff = 0.42 * scale;
        const backOff = 0.12 * scale;
        for (let i = 0; i < 4; i++) {
          const side = (i & 1) === 0 ? -1 : 1;
          const jitterLat = this.nextRange(-0.08, 0.08) * scale;
          const jitterBack = this.nextRange(-0.08, 0.12) * scale;
          const outSpeed = this.nextRange(0.45, 1.15);
          const loftSpeed = this.nextRange(0.5, 1.3);
          this.spawnParticle(
            skierPose.posX + rx * (side * latOff + jitterLat) - fwdX * (backOff + jitterBack),
            skierPose.posY + 0.06 + ry * side * latOff + ny * 0.04,
            skierPose.posZ + rz * (side * latOff + jitterLat) - fwdZ * (backOff + jitterBack),
            skierPose.velX * 0.2 + rx * side * outSpeed - fwdX * this.nextRange(0.4, 1.0),
            skierPose.velY * 0.1 + ry * side * outSpeed + ny * loftSpeed,
            skierPose.velZ * 0.2 + rz * side * outSpeed - fwdZ * this.nextRange(0.4, 1.0),
            this.nextRange(0.2, 0.32),
            this.nextRange(0.14, 0.24),
            1.0,
            3.6,
            0.55,
            style.r,
            style.g,
            style.b,
          );
        }
      }
      this.prevPoleCycle = cycle;
    } else if (!skierPose.poling || skierPose.walking) {
      this.prevPoleCycle = -1;
    }

    // 3. Integrate active particles & pack [0, activeCount) contiguously
    if (this.pool.activeCount === 0) {
      this.instancedMesh.count = 0;
      return;
    }

    if (camera) {
      _quat.copy(camera.quaternion);
    } else {
      // Default chase-camera-facing orientation (behind skier looking downhill-forward)
      _targetVec.set(-fwdX, 0.42, -fwdZ).normalize();
      _lookMat.lookAt(_targetVec, _originVec, _upVec);
      _quat.setFromRotationMatrix(_lookMat);
    }

    this.pool.step(safeDt, _quat, 0, 14.0, carveSizeCurve, carveAlphaCurve);
  }

  /**
   * Emits a warm sun-gold / frost-cream tailwind burst fanning backward & outward off both skis
   * when entering a Mountain Tailwind speed patch. Zero allocations (reuses `this.pool`).
   */
  triggerTailwindBurst(
    worldX: number,
    worldY: number,
    worldZ: number,
    headingRad: number,
    blizzardDim = 0,
  ): void {
    const fwdX = -Math.sin(headingRad);
    const fwdZ = -Math.cos(headingRad);
    const rightX = Math.cos(headingRad);
    const rightZ = -Math.sin(headingRad);
    const dim = 1 - clampFinite(blizzardDim, 0, 1, 0) * 0.22;
    const count = 14;
    for (let i = 0; i < count; i++) {
      const side = (i & 1) === 0 ? -1 : 1;
      const latOff = side * this.nextRange(0.2, 0.44);
      const backOff = this.nextRange(-0.08, 0.36);
      const outSpeed = this.nextRange(1.8, 4.6);
      const backSpeed = this.nextRange(1.6, 4.2);
      const shade = this.nextRange(0.92, 1.0) * dim;
      const isCream = i % 3 === 0;
      const r = 1.0 * shade;
      const g = (isCream ? 0.97 : 0.82) * shade;
      const b = (isCream ? 0.84 : 0.34) * shade;

      this.spawnParticle(
        worldX + rightX * latOff - fwdX * backOff,
        worldY + this.nextRange(0.14, 0.36),
        worldZ + rightZ * latOff - fwdZ * backOff,
        rightX * side * outSpeed - fwdX * backSpeed,
        this.nextRange(1.1, 2.8),
        rightZ * side * outSpeed - fwdZ * backSpeed,
        this.nextRange(0.36, 0.62),
        this.nextRange(0.34, 0.64),
        1.25,
        2.6,
        0.18,
        r,
        g,
        b,
      );
    }
  }

  /**
   * Emits a crisp cel-soft snow puff when the skier bumps past an uncollectible present
   * while carrying a full bag. Zero allocations.
   */
  triggerPresentBumpPuff(
    x: number,
    y: number,
    z: number,
    dirX: number,
    dirZ: number,
    blizzardDim = 0,
  ): void {
    const dLen = Math.hypot(dirX, dirZ);
    const kx = dLen > 1e-4 ? dirX / dLen : 1;
    const kz = dLen > 1e-4 ? dirZ / dLen : 0;
    const dim = 1 - clampFinite(blizzardDim, 0, 1, 0) * 0.35;
    const count = 14;
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + this.nextRange(-0.25, 0.25);
      const radSpeed = this.nextRange(1.6, 3.6);
      const kickBias = this.nextRange(1.0, 2.6);
      const shade = this.nextRange(0.88, 1.0) * dim;
      this.spawnParticle(
        x + Math.cos(ang) * 0.3 + kx * 0.12,
        y + 0.24 + this.nextRange(0, 0.16),
        z + Math.sin(ang) * 0.3 + kz * 0.12,
        Math.cos(ang) * radSpeed + kx * kickBias,
        this.nextRange(1.8, 3.6),
        Math.sin(ang) * radSpeed + kz * kickBias,
        this.nextRange(0.36, 0.56),
        this.nextRange(0.38, 0.68),
        1.0,
        3.2,
        0.55,
        0.36 * shade,
        0.56 * shade,
        0.86 * shade,
      );
    }
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    this.pool.shiftOrigin(dx, dy, dz);
  }

  reset(): void {
    this.pool.reset();
    this.emitAccum = 0;
    this.boostEmitAccum = 0;
    this.trueAirSec = 0;
    this.cushionTimeSec = 0;
    this.wasGrounded = true;
    this.hasPrevPose = false;
    this.prevPoleCycle = -1;
  }

  dispose(): void {
    this.reset();
    this.pool.dispose();
  }
}
