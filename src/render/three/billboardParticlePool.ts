import * as THREE from 'three';
import { clamp, clampFinite } from '../../core/math';
import { markAttributeUploadRange, type GraphicsUtils } from './graphicsUtils';

const _toCam = new THREE.Vector3();
const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _rollQuat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _color = new THREE.Color();
const _zAxis = new THREE.Vector3(0, 0, 1);

export interface SoftPuffTextureOptions {
  readonly name: string;
  readonly size?: number;
  readonly maxAlpha?: number;
  readonly alphaGain?: number;
  readonly cache?: boolean;
}

/** Generates a radial smoothstep soft puff RGBA `DataTexture` (32x32 default, sRGB, linear filter). */
export function createSoftPuffTexture(
  gfx: GraphicsUtils,
  opts: SoftPuffTextureOptions,
): THREE.DataTexture {
  const size = opts.size ?? 32;
  const maxAlpha = opts.maxAlpha ?? 235;
  const alphaGain = opts.alphaGain ?? 1.0;
  const data = new Uint8Array(size * size * 4);
  const half = (size - 1) * 0.5;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const falloff = clamp(1 - Math.hypot((x - half) / half, (y - half) / half), 0, 1);
      const celSoft = falloff * falloff * (3 - 2 * falloff);
      const idx = (y * size + x) * 4;
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = Math.round(clamp(celSoft * alphaGain, 0, 1) * maxAlpha);
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.name = opts.name;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  if (opts.cache) {
    gfx.markAsCache(tex, opts.name);
  }
  return tex;
}

/** Positions `target` offset toward `camera` by `forwardOffsetM`, aligns to camera (+ optional Z roll), and scales uniformly. */
export function orientCameraOffsetBillboard(
  target: THREE.Group,
  anchorX: number,
  anchorY: number,
  anchorZ: number,
  camera: THREE.Camera,
  forwardOffsetM: number,
  scale: number,
  rollRad = 0,
): void {
  _toCam.set(camera.position.x - anchorX, camera.position.y - anchorY, camera.position.z - anchorZ);
  const lenSq = _toCam.lengthSq();
  if (lenSq > 1e-6) {
    _toCam.multiplyScalar(forwardOffsetM / Math.sqrt(lenSq));
  } else {
    _toCam.set(0, 0, forwardOffsetM);
  }

  target.position.set(anchorX + _toCam.x, anchorY + _toCam.y, anchorZ + _toCam.z);
  target.quaternion.copy(camera.quaternion);
  if (rollRad !== 0) {
    target.rotateZ(rollRad);
  }
  target.scale.setScalar(scale);
}

export interface BillboardParticlePoolOptions {
  readonly name: string;
  readonly geoName?: string;
  readonly matName?: string;
  readonly capacity: number;
  readonly texture: THREE.DataTexture;
  readonly opacity?: number;
  readonly fog?: boolean;
  readonly renderOrder?: number;
  readonly side?: THREE.Side;
  readonly cacheResources?: boolean;
  readonly prefillAllColors?: boolean;
  readonly enableRoll?: boolean;
  readonly enablePerInstanceAlpha?: boolean;
  readonly enablePerParticleDrag?: boolean;
  readonly customProgramCacheKey?: string;
}

export type BillboardScalarCurve = (u: number) => number;

/** Zero-alloc SoA instanced billboard particle pool with ring overwrite, swap-remove, partial GPU uploads & rebase support. */
export class BillboardParticlePool {
  readonly mesh: THREE.InstancedMesh;
  readonly capacity: number;
  readonly px: Float32Array;

  private readonly py: Float32Array;
  private readonly pz: Float32Array;
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private readonly vz: Float32Array;
  private readonly age: Float32Array;
  private readonly life: Float32Array;
  private readonly baseSize: Float32Array;
  private readonly cr: Float32Array;
  private readonly cg: Float32Array;
  private readonly cb: Float32Array;
  private readonly rot: Float32Array | null;
  private readonly spin: Float32Array | null;
  private readonly aspect: Float32Array | null;
  private readonly dragRate: Float32Array | null;
  private readonly gravityScale: Float32Array | null;
  private readonly swapColumns: readonly Float32Array[];
  private readonly alphas: Float32Array | null;
  private readonly alphaAttr: THREE.InstancedBufferAttribute | null;
  private readonly gfx: GraphicsUtils;

  private _activeCount = 0;
  private overwriteCursor = 0;

  constructor(gfx: GraphicsUtils, opts: BillboardParticlePoolOptions) {
    this.gfx = gfx;
    const cap = opts.capacity;
    this.capacity = cap;

    const cols: Float32Array[] = [];
    const allocCol = (): Float32Array => {
      const arr = new Float32Array(cap);
      cols.push(arr);
      return arr;
    };

    this.px = allocCol();
    this.py = allocCol();
    this.pz = allocCol();
    this.vx = allocCol();
    this.vy = allocCol();
    this.vz = allocCol();
    this.age = allocCol();
    this.life = allocCol();
    this.baseSize = allocCol();
    this.cr = allocCol();
    this.cg = allocCol();
    this.cb = allocCol();
    this.rot = opts.enableRoll ? allocCol() : null;
    this.spin = opts.enableRoll ? allocCol() : null;
    this.aspect = opts.enableRoll ? allocCol() : null;
    this.dragRate = opts.enablePerParticleDrag ? allocCol() : null;
    this.gravityScale = opts.enablePerParticleDrag ? allocCol() : null;
    this.swapColumns = cols;

    const quadGeo = new THREE.PlaneGeometry(1, 1);
    quadGeo.name = opts.geoName ?? `${opts.name}QuadGeo`;
    if (opts.enablePerInstanceAlpha) {
      this.alphas = new Float32Array(cap);
      this.alphaAttr = new THREE.InstancedBufferAttribute(this.alphas, 1);
      this.alphaAttr.setUsage(THREE.DynamicDrawUsage);
      quadGeo.setAttribute('aParticleAlpha', this.alphaAttr);
    } else {
      this.alphas = null;
      this.alphaAttr = null;
    }
    if (opts.cacheResources) {
      gfx.markAsCache(quadGeo, quadGeo.name);
    }

    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: opts.texture,
      transparent: true,
      opacity: opts.opacity ?? 1,
      depthWrite: false,
      side: opts.side ?? THREE.FrontSide,
      fog: opts.fog ?? true,
    });
    mat.name = opts.matName ?? `${opts.name}Mat`;
    if (opts.enablePerInstanceAlpha) {
      const cacheKey = opts.customProgramCacheKey ?? 'billboard-particle-alpha-v1';
      mat.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nattribute float aParticleAlpha;\nvarying float vParticleAlpha;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvParticleAlpha = aParticleAlpha;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying float vParticleAlpha;')
          .replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.a *= vParticleAlpha;');
      };
      mat.customProgramCacheKey = () => cacheKey;
    }
    if (opts.cacheResources) {
      gfx.markAsCache(mat, mat.name);
    }

    this.mesh = gfx.createInstancedMesh(quadGeo, mat, cap, opts.name);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    if (opts.renderOrder !== undefined) {
      this.mesh.renderOrder = opts.renderOrder;
    }

    _color.setRGB(1, 1, 1);
    if (opts.prefillAllColors) {
      for (let i = 0; i < cap; i++) {
        this.mesh.setColorAt(i, _color);
      }
      if (this.mesh.instanceColor) {
        this.mesh.instanceColor.needsUpdate = true;
      }
    } else {
      this.mesh.setColorAt(0, _color);
    }
    this.mesh.count = 0;
  }

  get activeCount(): number {
    return this._activeCount;
  }

  spawn(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    lifeSec: number, size: number,
    r: number, g: number, b: number,
    aspectRatio = 1, drag = 0, gravScale = 0, rotRad = 0, spinRadPerSec = 0,
  ): number {
    let idx: number;
    if (this._activeCount < this.capacity) {
      idx = this._activeCount++;
    } else {
      idx = this.overwriteCursor;
      this.overwriteCursor = (this.overwriteCursor + 1) % this.capacity;
    }
    this.px[idx] = x;
    this.py[idx] = y;
    this.pz[idx] = z;
    this.vx[idx] = vx;
    this.vy[idx] = vy;
    this.vz[idx] = vz;
    this.age[idx] = 0;
    this.life[idx] = lifeSec;
    this.baseSize[idx] = size;
    this.cr[idx] = r;
    this.cg[idx] = g;
    this.cb[idx] = b;
    if (this.rot && this.spin && this.aspect) {
      this.rot[idx] = rotRad;
      this.spin[idx] = spinRadPerSec;
      this.aspect[idx] = aspectRatio;
    }
    if (this.dragRate && this.gravityScale) {
      this.dragRate[idx] = drag;
      this.gravityScale[idx] = gravScale;
    }
    return idx;
  }

  step(
    dtSec: number,
    billboardQuat: THREE.Quaternion,
    defaultDrag: number,
    gravityAccel: number,
    sizeCurve: BillboardScalarCurve,
    alphaCurve?: BillboardScalarCurve,
    maxDt = 0.1,
  ): void {
    if (this._activeCount === 0) {
      this.mesh.count = 0;
      return;
    }
    const safeDt = clampFinite(dtSec, 0, maxDt, 0);
    const sharedDamp = this.dragRate ? 1 : Math.exp(-defaultDrag * safeDt);
    const cols = this.swapColumns;
    const rotArr = this.rot;
    const spinArr = this.spin;
    const aspectArr = this.aspect;
    const dragArr = this.dragRate;
    const gravArr = this.gravityScale;
    const alphasArr = this.alphas;

    let i = 0;
    while (i < this._activeCount) {
      const nextAge = this.age[i]! + safeDt;
      const lifeSec = this.life[i]!;
      if (nextAge >= lifeSec) {
        const last = --this._activeCount;
        if (i !== last) {
          for (let c = 0; c < cols.length; c++) {
            const col = cols[c]!;
            col[i] = col[last]!;
          }
        }
        continue;
      }

      this.age[i] = nextAge;
      const damp = dragArr ? Math.exp(-dragArr[i]! * safeDt) : sharedDamp;
      const gravTerm = gravityAccel !== 0 ? gravityAccel * (gravArr ? gravArr[i]! : 1) * safeDt : 0;
      const vx = (this.vx[i] = this.vx[i]! * damp);
      const vy = (this.vy[i] = (this.vy[i]! - gravTerm) * damp);
      const vz = (this.vz[i] = this.vz[i]! * damp);
      const px = (this.px[i] = this.px[i]! + vx * safeDt);
      const py = (this.py[i] = this.py[i]! + vy * safeDt);
      const pz = (this.pz[i] = this.pz[i]! + vz * safeDt);

      const u = clamp(nextAge / lifeSec, 0, 1);
      const s = this.baseSize[i]! * sizeCurve(u);
      _pos.set(px, py, pz);
      if (rotArr && spinArr && aspectArr) {
        const nextRot = (rotArr[i] = rotArr[i]! + spinArr[i]! * safeDt);
        _rollQuat.setFromAxisAngle(_zAxis, nextRot).premultiply(billboardQuat);
        _scale.set(s, s * aspectArr[i]!, 1);
        _mat4.compose(_pos, _rollQuat, _scale);
      } else {
        _scale.set(s, s, 1);
        _mat4.compose(_pos, billboardQuat, _scale);
      }

      this.mesh.setMatrixAt(i, _mat4);
      this.mesh.setColorAt(i, _color.setRGB(this.cr[i]!, this.cg[i]!, this.cb[i]!));
      if (alphasArr && alphaCurve) {
        alphasArr[i] = alphaCurve(u);
      }
      i++;
    }

    this.mesh.count = this._activeCount;
    if (this._activeCount > 0) {
      markAttributeUploadRange(this.mesh.instanceMatrix, 0, this._activeCount * 16);
      if (this.mesh.instanceColor) {
        markAttributeUploadRange(this.mesh.instanceColor, 0, this._activeCount * 3);
      }
      if (this.alphaAttr) {
        markAttributeUploadRange(this.alphaAttr, 0, this._activeCount);
      }
    }
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    for (let i = 0; i < this._activeCount; i++) {
      this.px[i] = this.px[i]! - dx;
      this.py[i] = this.py[i]! - dy;
      this.pz[i] = this.pz[i]! - dz;
    }
  }

  reset(): void {
    this._activeCount = 0;
    this.overwriteCursor = 0;
    this.mesh.count = 0;
  }

  dispose(): void {
    this.reset();
    this.gfx.disposeObject(this.mesh);
  }
}
