import * as THREE from 'three';
import { clamp } from '../../core/math';
import type { ReadonlySimState } from '../../sim/contracts';
import type { GraphicsUtils } from './graphicsUtils';
import { buildMergedColoredGeometry } from './meshFactory';
import type { SharedToonMaterials } from './toonMaterials';

const MAX_HELI_FX_PARTICLES = 72;
const FX_TEX_SIZE = 32;

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _color = new THREE.Color();
const _camPos = new THREE.Vector3();

function createSoftPuffTexture(): THREE.DataTexture {
  const size = FX_TEX_SIZE;
  const data = new Uint8Array(size * size * 4);
  const half = (size - 1) * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const r = Math.hypot(dx, dy);
      const falloff = clamp(1 - r, 0, 1);
      const alpha = Math.round(falloff * falloff * (3 - 2 * falloff) * 235);
      const idx = (y * size + x) * 4;
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = alpha;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.name = 'HeliFxPuffTex';
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural low-poly Storybook Alpine Rescue Helicopter with spinning main & tail rotors,
 * translucent rotor disc, dynamic telescoping winch cable, and pooled orange rescue flare +
 * snow downwash particles. Zero external assets, zero per-frame allocations, WORLD_REBASED safe.
 */
export class RescueHelicopter {
  readonly rootGroup: THREE.Group;
  readonly fxMesh: THREE.InstancedMesh;

  private readonly gfx: GraphicsUtils;
  private readonly bodyTiltGroup: THREE.Group;
  private readonly mainRotorGroup: THREE.Group;
  private readonly tailRotorGroup: THREE.Group;
  private readonly winchCableMesh: THREE.Mesh;

  private mainRotorAngleRad = 0;
  private tailRotorAngleRad = 0;
  private flareAccum = 0;
  private downwashAccum = 0;
  private rngState = 0x51a7f011;

  private readonly fxPx = new Float32Array(MAX_HELI_FX_PARTICLES);
  private readonly fxPy = new Float32Array(MAX_HELI_FX_PARTICLES);
  private readonly fxPz = new Float32Array(MAX_HELI_FX_PARTICLES);
  private readonly fxVx = new Float32Array(MAX_HELI_FX_PARTICLES);
  private readonly fxVy = new Float32Array(MAX_HELI_FX_PARTICLES);
  private readonly fxVz = new Float32Array(MAX_HELI_FX_PARTICLES);
  private readonly fxAge = new Float32Array(MAX_HELI_FX_PARTICLES);
  private readonly fxLife = new Float32Array(MAX_HELI_FX_PARTICLES);
  private readonly fxSize = new Float32Array(MAX_HELI_FX_PARTICLES);
  private readonly fxCr = new Float32Array(MAX_HELI_FX_PARTICLES);
  private readonly fxCg = new Float32Array(MAX_HELI_FX_PARTICLES);
  private readonly fxCb = new Float32Array(MAX_HELI_FX_PARTICLES);
  private readonly fxCount: number = MAX_HELI_FX_PARTICLES;
  private activeFxCount = 0;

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

    // 1. Storybook Vermilion & Cream Alpine Rescue Fuselage (-Z forward)
    const fuselageGeo = buildMergedColoredGeometry(
      [
        // Main cabin body (Vermilion red)
        { geometry: new THREE.BoxGeometry(1.75, 1.38, 3.25), color: '#d9483b', ty: 0.45, tz: 0.05 },
        // Rounded upper dome
        { geometry: new THREE.BoxGeometry(1.5, 0.36, 2.55), color: '#d9483b', ty: 1.24, tz: 0.12 },
        // Rounded nose prow
        { geometry: new THREE.BoxGeometry(1.52, 0.92, 0.95), color: '#d9483b', ty: 0.25, tz: -1.78, rx: 0.18 },
        // Cream belly stripe & door lower panel
        { geometry: new THREE.BoxGeometry(1.82, 0.42, 2.85), color: '#fdf6e3', ty: -0.06, tz: 0.02 },
        // White rescue cross emblem badges (L & R doors)
        { geometry: new THREE.BoxGeometry(1.86, 0.48, 0.16), color: '#ffffff', ty: 0.56, tz: 0.22 },
        { geometry: new THREE.BoxGeometry(1.86, 0.16, 0.48), color: '#ffffff', ty: 0.56, tz: 0.22 },
        // Cobalt panoramic cockpit bubble
        { geometry: new THREE.BoxGeometry(1.42, 0.72, 1.15), color: '#2c63b5', ty: 0.66, tz: -1.35, rx: 0.24 },
        // Twin charcoal landing skids & struts
        { geometry: new THREE.BoxGeometry(0.14, 0.12, 3.3), color: '#22332d', tx: -0.96, ty: -0.78, tz: -0.1 },
        { geometry: new THREE.BoxGeometry(0.14, 0.12, 3.3), color: '#22332d', tx: 0.96, ty: -0.78, tz: -0.1 },
        { geometry: new THREE.CylinderGeometry(0.06, 0.06, 0.65, 6), color: '#22332d', tx: -0.82, ty: -0.48, tz: -0.9, rz: 0.35 },
        { geometry: new THREE.CylinderGeometry(0.06, 0.06, 0.65, 6), color: '#22332d', tx: 0.82, ty: -0.48, tz: -0.9, rz: -0.35 },
        { geometry: new THREE.CylinderGeometry(0.06, 0.06, 0.65, 6), color: '#22332d', tx: -0.82, ty: -0.48, tz: 0.85, rz: 0.35 },
        { geometry: new THREE.CylinderGeometry(0.06, 0.06, 0.65, 6), color: '#22332d', tx: 0.82, ty: -0.48, tz: 0.85, rz: -0.35 },
        // Tail boom & cream Alpine vertical tail fin
        { geometry: new THREE.BoxGeometry(0.46, 0.46, 2.75), color: '#d9483b', ty: 0.58, tz: 2.85, rx: 0.05 },
        { geometry: new THREE.BoxGeometry(0.18, 1.15, 0.68), color: '#fdf6e3', ty: 1.08, tz: 3.98, rx: -0.22 },
        { geometry: new THREE.BoxGeometry(1.18, 0.1, 0.38), color: '#fdf6e3', ty: 0.62, tz: 3.55 },
        // Rotor mast & belly winch pod
        { geometry: new THREE.CylinderGeometry(0.14, 0.18, 0.42, 8), color: '#22332d', ty: 1.54, tz: 0.05 },
        { geometry: new THREE.BoxGeometry(0.38, 0.24, 0.42), color: '#f2a922', ty: -0.32, tz: 0.05 },
      ],
      'RescueHeliFuselageGeo',
      true,
    );
    const fuselageMesh = this.gfx.createMesh(
      fuselageGeo,
      materials.propToonMaterial,
      'RescueHeliFuselage',
    );
    fuselageMesh.castShadow = true;
    const fuselageOutline = this.gfx.createMesh(
      fuselageGeo,
      outlineMaterial,
      'RescueHeliFuselageOutline',
    );
    fuselageMesh.add(fuselageOutline);
    this.bodyTiltGroup.add(fuselageMesh);

    // 2. Spinning Main Rotor + Storybook Blur Disc
    this.mainRotorGroup = new THREE.Group();
    this.mainRotorGroup.name = 'RescueHeliMainRotor';
    this.mainRotorGroup.position.set(0, 1.74, 0.05);

    const bladeGeo = buildMergedColoredGeometry(
      [
        { geometry: new THREE.BoxGeometry(5.6, 0.05, 0.22), color: '#22332d' },
        { geometry: new THREE.BoxGeometry(0.22, 0.05, 5.6), color: '#22332d' },
        { geometry: new THREE.BoxGeometry(0.45, 0.055, 0.23), color: '#f2a922', tx: -2.65 },
        { geometry: new THREE.BoxGeometry(0.45, 0.055, 0.23), color: '#f2a922', tx: 2.65 },
        { geometry: new THREE.BoxGeometry(0.23, 0.055, 0.45), color: '#f2a922', tz: -2.65 },
        { geometry: new THREE.BoxGeometry(0.23, 0.055, 0.45), color: '#f2a922', tz: 2.65 },
      ],
      'RescueHeliMainBladesGeo',
      true,
    );
    const mainBlades = this.gfx.createMesh(
      bladeGeo,
      materials.propToonMaterial,
      'RescueHeliMainBlades',
    );
    this.mainRotorGroup.add(mainBlades);

    const blurDiscGeo = new THREE.CylinderGeometry(2.85, 2.85, 0.02, 24);
    blurDiscGeo.name = 'RescueHeliRotorBlurGeo';
    const blurDiscMat = new THREE.MeshBasicMaterial({
      color: '#fff6df',
      transparent: true,
      opacity: 0.2,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    blurDiscMat.name = 'RescueHeliRotorBlurMat';
    const blurDiscMesh = this.gfx.createMesh(
      blurDiscGeo,
      blurDiscMat,
      'RescueHeliRotorBlurDisc',
    );
    this.mainRotorGroup.add(blurDiscMesh);
    this.bodyTiltGroup.add(this.mainRotorGroup);

    // 3. Spinning Tail Rotor
    this.tailRotorGroup = new THREE.Group();
    this.tailRotorGroup.name = 'RescueHeliTailRotor';
    this.tailRotorGroup.position.set(0.2, 1.24, 4.02);
    const tailBladeGeo = buildMergedColoredGeometry(
      [
        { geometry: new THREE.BoxGeometry(0.05, 1.05, 0.14), color: '#22332d' },
        { geometry: new THREE.BoxGeometry(0.055, 0.2, 0.15), color: '#f2a922', ty: 0.46 },
        { geometry: new THREE.BoxGeometry(0.055, 0.2, 0.15), color: '#f2a922', ty: -0.46 },
      ],
      'RescueHeliTailBladesGeo',
      true,
    );
    const tailBlades = this.gfx.createMesh(
      tailBladeGeo,
      materials.propToonMaterial,
      'RescueHeliTailBlades',
    );
    this.tailRotorGroup.add(tailBlades);
    this.bodyTiltGroup.add(this.tailRotorGroup);

    // 4. Telescoping Steel Winch Cable (unit-height cylinder stretched downward from belly pod)
    const cableGeo = new THREE.CylinderGeometry(0.032, 0.032, 1.0, 6);
    cableGeo.translate(0, -0.5, 0);
    cableGeo.name = 'RescueHeliWinchCableGeo';
    const cableMat = new THREE.MeshBasicMaterial({ color: '#1f2937' });
    cableMat.name = 'RescueHeliWinchCableMat';
    this.winchCableMesh = this.gfx.createMesh(
      cableGeo,
      cableMat,
      'RescueHeliWinchCable',
    );
    this.winchCableMesh.position.set(0, -0.3, 0.05);
    this.winchCableMesh.visible = false;
    this.rootGroup.add(this.winchCableMesh);

    // 5. Pooled Orange Rescue Flare Smoke + Rotor Snow Downwash FX (world-space InstancedMesh)
    const fxGeo = new THREE.PlaneGeometry(1, 1);
    fxGeo.name = 'RescueHeliFxQuadGeo';
    const fxTex = createSoftPuffTexture();
    const fxMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: fxTex,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    fxMat.name = 'RescueHeliFxMat';
    this.fxMesh = this.gfx.createInstancedMesh(
      fxGeo,
      fxMat,
      MAX_HELI_FX_PARTICLES,
      'RescueHeliFxMesh',
    );
    // Pre-allocate instanceColor buffer once during construction (zero per-frame allocs)
    this.fxMesh.setColorAt(0, _color.setRGB(1, 1, 1));
    this.fxMesh.count = 0;
  }

  handleWorldRebased(dx: number, dy: number, dz: number): void {
    for (let i = 0; i < this.activeFxCount; i++) {
      this.fxPx[i] = this.fxPx[i]! - dx;
      this.fxPy[i] = this.fxPy[i]! - dy;
      this.fxPz[i] = this.fxPz[i]! - dz;
    }
  }

  reset(): void {
    this.rootGroup.visible = false;
    this.winchCableMesh.visible = false;
    this.activeFxCount = 0;
    this.fxMesh.count = 0;
    this.flareAccum = 0;
    this.downwashAccum = 0;
  }

  sync(
    simState: ReadonlySimState,
    _alpha: number,
    frameDtSec: number,
    camera: THREE.Camera,
  ): void {
    const dt = clamp(frameDtSec, 0, 0.08);
    const a = simState.airlift;

    if (!a.active) {
      this.rootGroup.visible = false;
      this.winchCableMesh.visible = false;
    } else {
      this.rootGroup.visible = true;
      this.rootGroup.position.set(a.heliX, a.heliY, a.heliZ);
      this.rootGroup.rotation.set(0, a.heliYawRad, 0, 'YXZ');
      this.bodyTiltGroup.rotation.set(a.heliPitchRad, 0, a.heliBankRad, 'YXZ');

      this.mainRotorAngleRad = (this.mainRotorAngleRad + dt * 28.0) % (Math.PI * 2);
      this.tailRotorAngleRad = (this.tailRotorAngleRad + dt * 44.0) % (Math.PI * 2);
      this.mainRotorGroup.rotation.y = this.mainRotorAngleRad;
      this.tailRotorGroup.rotation.x = this.tailRotorAngleRad;

      if (a.cableLengthM > 0.15) {
        this.winchCableMesh.visible = true;
        this.winchCableMesh.scale.set(1, a.cableLengthM, 1);
      } else {
        this.winchCableMesh.visible = false;
      }

      if (dt > 0) {
        if (a.flareActive) {
          this.flareAccum += dt * 26;
          while (this.flareAccum >= 1) {
            this.flareAccum -= 1;
            this.emitParticle(
              a.startX + (this.nextRand() - 0.5) * 0.55,
              a.startY + 0.35,
              a.startZ + (this.nextRand() - 0.5) * 0.55,
              (this.nextRand() - 0.5) * 1.6,
              3.4 + this.nextRand() * 2.2,
              (this.nextRand() - 0.5) * 1.6,
              0.72 + this.nextRand() * 0.35,
              0.75 + this.nextRand() * 0.65,
              1.0,
              0.45,
              0.16,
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
    this.gfx.disposeObject(this.fxMesh);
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
    let idx = this.activeFxCount;
    if (idx >= this.fxCount) {
      idx = 0;
    } else {
      this.activeFxCount++;
    }
    this.fxPx[idx] = x;
    this.fxPy[idx] = y;
    this.fxPz[idx] = z;
    this.fxVx[idx] = vx;
    this.fxVy[idx] = vy;
    this.fxVz[idx] = vz;
    this.fxAge[idx] = 0;
    this.fxLife[idx] = life;
    this.fxSize[idx] = size;
    this.fxCr[idx] = r;
    this.fxCg[idx] = g;
    this.fxCb[idx] = b;
  }

  private stepAndWriteParticles(dt: number, camera: THREE.Camera): void {
    if (this.activeFxCount === 0) {
      this.fxMesh.count = 0;
      return;
    }

    camera.getWorldPosition(_camPos);
    _quat.copy(camera.quaternion);

    let i = 0;
    while (i < this.activeFxCount) {
      const nextAge = this.fxAge[i]! + dt;
      const life = this.fxLife[i]!;
      if (nextAge >= life) {
        const last = --this.activeFxCount;
        if (i !== last) {
          this.fxPx[i] = this.fxPx[last]!;
          this.fxPy[i] = this.fxPy[last]!;
          this.fxPz[i] = this.fxPz[last]!;
          this.fxVx[i] = this.fxVx[last]!;
          this.fxVy[i] = this.fxVy[last]!;
          this.fxVz[i] = this.fxVz[last]!;
          this.fxAge[i] = this.fxAge[last]!;
          this.fxLife[i] = this.fxLife[last]!;
          this.fxSize[i] = this.fxSize[last]!;
          this.fxCr[i] = this.fxCr[last]!;
          this.fxCg[i] = this.fxCg[last]!;
          this.fxCb[i] = this.fxCb[last]!;
        }
        continue;
      }

      this.fxAge[i] = nextAge;
      const dampFactor = Math.exp(-2.2 * dt);
      this.fxVx[i] = this.fxVx[i]! * dampFactor;
      this.fxVy[i] = this.fxVy[i]! * dampFactor;
      this.fxVz[i] = this.fxVz[i]! * dampFactor;
      this.fxPx[i] = this.fxPx[i]! + this.fxVx[i]! * dt;
      this.fxPy[i] = this.fxPy[i]! + this.fxVy[i]! * dt;
      this.fxPz[i] = this.fxPz[i]! + this.fxVz[i]! * dt;

      const u = clamp(nextAge / life, 0, 1);
      const s = this.fxSize[i]! * (0.65 + Math.sin(u * Math.PI) * 1.15) * (1 - u * 0.45);
      _pos.set(this.fxPx[i]!, this.fxPy[i]!, this.fxPz[i]!);
      _scale.set(s, s, 1);
      _mat4.compose(_pos, _quat, _scale);
      this.fxMesh.setMatrixAt(i, _mat4);
      _color.setRGB(this.fxCr[i]!, this.fxCg[i]!, this.fxCb[i]!);
      this.fxMesh.setColorAt(i, _color);
      i++;
    }

    this.fxMesh.count = this.activeFxCount;
    if (this.activeFxCount > 0) {
      this.fxMesh.instanceMatrix.needsUpdate = true;
      if (this.fxMesh.instanceColor) {
        this.fxMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  private nextRand(): number {
    let t = (this.rngState += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}
