import * as THREE from 'three';
import { clampFinite } from '../../core/math';
import type { ReadonlySimState } from '../../sim/contracts';
import { BillboardParticlePool, createSoftPuffTexture } from './billboardParticlePool';
import type { GraphicsUtils } from './graphicsUtils';
import {
  buildFolkHelicopterGeometries,
  createFolkHelicopterMaterials,
} from './models/folkHelicopterModel';
import type { SharedToonMaterials } from './toonMaterials';

const MAX_HELI_FX_PARTICLES = 72;
const FLARE_LATERAL_OFFSET_M = 0.9;
const FLARE_DOWNHILL_OFFSET_M = 0.55;

const _quat = new THREE.Quaternion();

function heliFxSizeCurve(u: number): number {
  return (0.5 + Math.sin(u * Math.PI) * 1.0) * (1 - u * 0.35);
}

function heliFxAlphaCurve(u: number): number {
  const rise = 0.42 + 0.58 * Math.min(1, u * 4.0);
  return rise * (1 - u) * (1 - 0.25 * u);
}

/**
 * Procedural low-poly Storybook Alpine Rescue Helicopter with spinning main & tail rotors,
 * translucent rotor disc, dynamic telescoping winch cable, and pooled orange rescue flare +
 * snow downwash particles. Zero external assets, zero per-frame allocations, WORLD_REBASED safe.
 */
export class RescueHelicopter {
  readonly rootGroup: THREE.Group;
  readonly fxMesh: THREE.InstancedMesh;
  readonly fxPx: Float32Array;
  readonly fxCount = MAX_HELI_FX_PARTICLES;

  private readonly gfx: GraphicsUtils;
  private readonly fxPool: BillboardParticlePool;
  private readonly bodyTiltGroup: THREE.Group;
  private readonly mainRotorGroup: THREE.Group;
  private readonly mainRotorDiscMesh: THREE.Mesh;
  private readonly tailRotorGroup: THREE.Group;
  private readonly tailRotorDiscMesh: THREE.Mesh;
  private readonly winchCableMesh: THREE.Mesh;

  private mainRotorAngleRad = 0;
  private tailRotorAngleRad = 0;
  private mainDiscAngleRad = 0;
  private tailDiscAngleRad = 0;
  private flareAccum = 0;
  private downwashAccum = 0;
  private rngState = 0x51a7f011;

  constructor(
    gfx: GraphicsUtils,
    materials: SharedToonMaterials,
    outlineMaterial: THREE.Material,
  ) {
    this.gfx = gfx;
    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'RescueHelicopterRoot';
    this.rootGroup.visible = false;

    this.bodyTiltGroup = new THREE.Group();
    this.bodyTiltGroup.name = 'RescueHeliTiltBody';
    this.rootGroup.add(this.bodyTiltGroup);

    // 1. Folk-Art Painted Alpine Rescue Helicopter (Concept Art Image 3)
    const heliMats = createFolkHelicopterMaterials(this.gfx, materials);
    const heliGeos = buildFolkHelicopterGeometries();

    const fuselageMesh = this.gfx.createMesh(
      heliGeos.fuselageGeo,
      heliMats.heliToonMaterial,
      'RescueHeliFuselage',
    );
    fuselageMesh.castShadow = true;
    const fuselageOutline = this.gfx.createMesh(
      heliGeos.fuselageGeo,
      outlineMaterial,
      'RescueHeliFuselageOutline',
    );
    fuselageOutline.castShadow = false;
    fuselageMesh.add(fuselageOutline);
    this.bodyTiltGroup.add(fuselageMesh);

    // 2. 4-Blade Folk-Art Main Rotor + Translucent Swirling Cerulean Disc
    this.mainRotorGroup = new THREE.Group();
    this.mainRotorGroup.name = 'RescueHeliMainRotor';
    this.mainRotorGroup.position.set(0, 1.92, -0.02);

    const mainBlades = this.gfx.createMesh(
      heliGeos.mainBladesGeo,
      heliMats.heliToonMaterial,
      'RescueHeliMainBlades',
    );
    this.mainRotorGroup.add(mainBlades);

    const blurDiscGeo = new THREE.CircleGeometry(2.92, 32);
    blurDiscGeo.rotateX(-Math.PI * 0.5);
    blurDiscGeo.name = 'RescueHeliRotorBlurGeo';
    this.mainRotorDiscMesh = this.gfx.createMesh(
      blurDiscGeo,
      heliMats.mainRotorDiscMat,
      'RescueHeliRotorBlurDisc',
    );
    this.mainRotorDiscMesh.position.set(0, 1.91, -0.02);
    this.mainRotorDiscMesh.castShadow = false;
    this.mainRotorDiscMesh.renderOrder = 3;
    this.bodyTiltGroup.add(this.mainRotorGroup, this.mainRotorDiscMesh);

    // 3. 4-Blade Folk-Art Tail Rotor + Pale Cerulean Wash Halo
    this.tailRotorGroup = new THREE.Group();
    this.tailRotorGroup.name = 'RescueHeliTailRotor';
    this.tailRotorGroup.position.set(0.18, 1.28, 4.1);
    const tailBlades = this.gfx.createMesh(
      heliGeos.tailBladesGeo,
      heliMats.heliToonMaterial,
      'RescueHeliTailBlades',
    );
    this.tailRotorGroup.add(tailBlades);

    const tailBlurGeo = new THREE.CircleGeometry(0.64, 24);
    tailBlurGeo.rotateY(Math.PI * 0.5);
    tailBlurGeo.name = 'RescueHeliTailBlurGeo';
    this.tailRotorDiscMesh = this.gfx.createMesh(
      tailBlurGeo,
      heliMats.tailRotorDiscMat,
      'RescueHeliTailBlurDisc',
    );
    this.tailRotorDiscMesh.position.set(0.17, 1.28, 4.1);
    this.tailRotorDiscMesh.castShadow = false;
    this.tailRotorDiscMesh.renderOrder = 3;
    this.bodyTiltGroup.add(this.tailRotorGroup, this.tailRotorDiscMesh);

    // 4. Telescoping Steel Winch Cable (unit-height cylinder stretched downward from belly)
    const cableGeo = new THREE.CylinderGeometry(0.032, 0.032, 1.0, 6);
    cableGeo.translate(0, -0.5, 0);
    cableGeo.name = 'RescueHeliWinchCableGeo';
    const cableMat = new THREE.MeshBasicMaterial({ color: '#1d4566' });
    cableMat.name = 'RescueHeliWinchCableMat';
    this.winchCableMesh = this.gfx.createMesh(
      cableGeo,
      cableMat,
      'RescueHeliWinchCable',
    );
    this.winchCableMesh.position.set(0, -0.34, 0.02);
    this.winchCableMesh.visible = false;
    this.rootGroup.add(this.winchCableMesh);

    // 5. Pooled Orange Rescue Flare Smoke + Rotor Snow Downwash FX (world-space InstancedMesh)
    const fxTex = createSoftPuffTexture(this.gfx, {
      name: 'HeliFxPuffTex',
      size: 32,
      maxAlpha: 215,
      alphaGain: 1.0,
      cache: false,
    });
    this.fxPool = new BillboardParticlePool(this.gfx, {
      name: 'RescueHeliFxMesh',
      geoName: 'RescueHeliFxQuadGeo',
      matName: 'RescueHeliFxMat',
      capacity: MAX_HELI_FX_PARTICLES,
      texture: fxTex,
      opacity: 0.64,
      fog: true,
      enablePerInstanceAlpha: true,
      customProgramCacheKey: 'rescue-heli-fx-alpha-v1',
    });
    this.fxMesh = this.fxPool.mesh;
    this.fxPx = this.fxPool.px;
  }

  handleWorldRebased(dx: number, dy: number, dz: number): void {
    this.fxPool.shiftOrigin(dx, dy, dz);
  }

  reset(): void {
    this.rootGroup.visible = false;
    this.winchCableMesh.visible = false;
    this.fxPool.reset();
    this.flareAccum = 0;
    this.downwashAccum = 0;
  }

  sync(
    simState: ReadonlySimState,
    _alpha: number,
    frameDtSec: number,
    camera: THREE.Camera,
  ): void {
    const dt = simState.paused ? 0 : clampFinite(frameDtSec, 0, 0.08, 0);
    const a = simState.airlift;

    if (!a.active) {
      this.rootGroup.visible = false;
      this.winchCableMesh.visible = false;
    } else {
      this.rootGroup.visible = true;
      this.rootGroup.position.set(a.heliX, a.heliY, a.heliZ);
      this.rootGroup.rotation.set(0, a.heliYawRad, 0, 'YXZ');
      this.bodyTiltGroup.rotation.set(a.heliPitchRad, 0, a.heliBankRad, 'YXZ');

      this.mainRotorAngleRad = (this.mainRotorAngleRad + dt * 24.0) % (Math.PI * 2);
      this.tailRotorAngleRad = (this.tailRotorAngleRad + dt * 38.0) % (Math.PI * 2);
      this.mainDiscAngleRad = (this.mainDiscAngleRad + dt * 8.0) % (Math.PI * 2);
      this.tailDiscAngleRad = (this.tailDiscAngleRad + dt * 10.0) % (Math.PI * 2);
      this.mainRotorGroup.rotation.y = this.mainRotorAngleRad;
      this.tailRotorGroup.rotation.x = this.tailRotorAngleRad;
      this.mainRotorDiscMesh.rotation.y = this.mainDiscAngleRad;
      this.tailRotorDiscMesh.rotation.x = this.tailDiscAngleRad;

      if (a.cableLengthM > 0.15) {
        this.winchCableMesh.visible = true;
        this.winchCableMesh.scale.set(1, a.cableLengthM, 1);
      } else {
        this.winchCableMesh.visible = false;
      }

      if (dt > 0) {
        if (a.flareActive) {
          // Offset flare emitter laterally & downhill (~1.05 m) from skier center along the
          // camera-to-skier horizontal frame so smoke reads vividly without obscuring ragdoll.
          const toX = a.startX - camera.position.x;
          const toZ = a.startZ - camera.position.z;
          const toLen = Math.hypot(toX, toZ);
          const fwdX = toLen > 1e-3 ? toX / toLen : 0;
          const fwdZ = toLen > 1e-3 ? toZ / toLen : -1;
          const latSign = simState.surfaceSample.x < 0 ? -1 : 1;
          const sideX = -fwdZ * latSign;
          const sideZ = fwdX * latSign;
          const flareOriginX =
            a.startX + sideX * FLARE_LATERAL_OFFSET_M + fwdX * FLARE_DOWNHILL_OFFSET_M;
          const flareOriginZ =
            a.startZ + sideZ * FLARE_LATERAL_OFFSET_M + fwdZ * FLARE_DOWNHILL_OFFSET_M;

          this.flareAccum += dt * 24;
          while (this.flareAccum >= 1) {
            this.flareAccum -= 1;
            const driftSide = 0.5 + this.nextRand() * 0.55;
            const driftFwd = 0.25 + this.nextRand() * 0.45;
            this.emitParticle(
              flareOriginX + (this.nextRand() - 0.5) * 0.34,
              a.startY + 0.2,
              flareOriginZ + (this.nextRand() - 0.5) * 0.34,
              sideX * driftSide + fwdX * driftFwd + (this.nextRand() - 0.5) * 0.85,
              3.6 + this.nextRand() * 2.1,
              sideZ * driftSide + fwdZ * driftFwd + (this.nextRand() - 0.5) * 0.85,
              0.78 + this.nextRand() * 0.34,
              0.54 + this.nextRand() * 0.42,
              1.0,
              0.47,
              0.15,
            );
          }
        }

        const groundClear = a.heliY - simState.surfaceSample.groundY;
        if (groundClear > 0 && groundClear < 16) {
          this.downwashAccum += dt * 34;
          while (this.downwashAccum >= 1) {
            this.downwashAccum -= 1;
            const ang = this.nextRand() * Math.PI * 2;
            const rad = 0.8 + this.nextRand() * 1.8;
            const cosA = Math.cos(ang);
            const sinA = Math.sin(ang);
            this.emitParticle(
              a.heliX + cosA * rad,
              simState.surfaceSample.groundY + 0.35,
              a.heliZ + sinA * rad,
              cosA * (4.2 + this.nextRand() * 2.5),
              0.8 + this.nextRand() * 1.1,
              sinA * (4.2 + this.nextRand() * 2.5),
              0.42 + this.nextRand() * 0.25,
              0.65 + this.nextRand() * 0.55,
              0.96,
              0.98,
              1.0,
            );
          }
        }
      }
    }

    this.stepAndWriteParticles(dt, camera);
  }

  dispose(): void {
    this.gfx.disposeObject(this.rootGroup);
    this.fxPool.dispose();
  }

  private emitParticle(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    size: number,
    r: number,
    g: number,
    b: number,
  ): void {
    this.fxPool.spawn(x, y, z, vx, vy, vz, life, size, r, g, b);
  }

  private stepAndWriteParticles(dt: number, camera: THREE.Camera): void {
    _quat.copy(camera.quaternion);
    this.fxPool.step(dt, _quat, 2.2, 0, heliFxSizeCurve, heliFxAlphaCurve);
  }

  private nextRand(): number {
    let t = (this.rngState += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}
