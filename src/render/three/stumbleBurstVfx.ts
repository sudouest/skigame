import * as THREE from 'three';
import { clamp } from '../../core/math';
import type { GraphicsUtils } from './graphicsUtils';

const BURST_DURATION_SEC = 0.44;

interface ComicRaySpec {
  readonly angleDeg: number;
  readonly rIn: number;
  readonly rOut: number;
  readonly halfWidth: number;
}

// Asymmetric radial ink rays leaving a clear silhouette pocket around the skier & above snow
const COMIC_RAY_SPECS: readonly ComicRaySpec[] = [
  { angleDeg: 0, rIn: 1.02, rOut: 2.02, halfWidth: 0.044 },
  { angleDeg: 35, rIn: 0.96, rOut: 2.22, halfWidth: 0.048 },
  { angleDeg: 47, rIn: 1.12, rOut: 2.08, halfWidth: 0.038 },
  { angleDeg: 88, rIn: 1.14, rOut: 2.34, halfWidth: 0.046 },
  { angleDeg: 112, rIn: 1.06, rOut: 1.98, halfWidth: 0.042 },
  { angleDeg: 194, rIn: 0.84, rOut: 1.24, halfWidth: 0.032 },
  { angleDeg: 236, rIn: 1.0, rOut: 1.82, halfWidth: 0.042 },
  { angleDeg: 286, rIn: 1.1, rOut: 2.32, halfWidth: 0.048 },
  { angleDeg: 324, rIn: 0.98, rOut: 2.14, halfWidth: 0.046 },
];

const _toCam = new THREE.Vector3();

function buildComicInkBurstGeometry(): THREE.BufferGeometry {
  const rayCount = COMIC_RAY_SPECS.length;
  const positions = new Float32Array(rayCount * 4 * 3);
  const normals = new Float32Array(rayCount * 4 * 3);
  const indices: number[] = [];

  for (let i = 0; i < rayCount; i++) {
    const spec = COMIC_RAY_SPECS[i]!;
    const theta = (spec.angleDeg * Math.PI) / 180;
    const dx = Math.sin(theta);
    const dy = Math.cos(theta);
    // Perpendicular right vector in local XY plane (dir x perp = -z; perp_right = (-dy, dx))
    const px = -dy;
    const py = dx;
    const rMid = spec.rIn + (spec.rOut - spec.rIn) * 0.62;

    const vBase = i * 4;
    const pBase = vBase * 3;

    // v0: sharp inner tip
    positions[pBase] = dx * spec.rIn;
    positions[pBase + 1] = dy * spec.rIn;
    positions[pBase + 2] = 0;

    // v1: belly side A
    positions[pBase + 3] = dx * rMid + px * spec.halfWidth;
    positions[pBase + 4] = dy * rMid + py * spec.halfWidth;
    positions[pBase + 5] = 0;

    // v2: sharp outer tip
    positions[pBase + 6] = dx * spec.rOut;
    positions[pBase + 7] = dy * spec.rOut;
    positions[pBase + 8] = 0;

    // v3: belly side B
    positions[pBase + 9] = dx * rMid - px * spec.halfWidth;
    positions[pBase + 10] = dy * rMid - py * spec.halfWidth;
    positions[pBase + 11] = 0;

    for (let k = 0; k < 4; k++) {
      normals[pBase + k * 3] = 0;
      normals[pBase + k * 3 + 1] = 0;
      normals[pBase + k * 3 + 2] = 1;
    }

    indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * Stylized comic radial ink-line burst around the skier on minor obstacle stumbles,
 * replacing full-screen flash overlays. Single draw call, zero per-frame allocations.
 */
export class StumbleBurstVfx {
  readonly rootGroup: THREE.Group;
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;

  private readonly gfx: GraphicsUtils;
  private readonly material: THREE.MeshBasicMaterial;
  private timerSec = 0;
  private rollJitterRad = 0;
  private triggerCount = 0;

  constructor(gfx: GraphicsUtils) {
    this.gfx = gfx;
    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'StumbleBurstVfxGroup';

    const geometry = buildComicInkBurstGeometry();
    this.material = new THREE.MeshBasicMaterial({
      color: 0x1c312b,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });

    this.mesh = this.gfx.createMesh(geometry, this.material, 'StumbleBurstMesh');
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.visible = false;
    this.rootGroup.add(this.mesh);
  }

  get isActive(): boolean {
    return this.timerSec > 0;
  }

  trigger(): void {
    this.timerSec = BURST_DURATION_SEC;
    this.triggerCount += 1;
    // Deterministic slight angle variation so consecutive stumbles feel hand-drawn
    const hash = Math.sin(this.triggerCount * 12.9898) * 43758.5453;
    const unit = hash - Math.floor(hash);
    this.rollJitterRad = (unit * 2 - 1) * 0.14;
    this.material.opacity = 0.95;
    this.mesh.visible = true;
  }

  reset(): void {
    this.timerSec = 0;
    this.material.opacity = 0;
    this.mesh.visible = false;
    this.rootGroup.scale.setScalar(1);
  }

  sync(
    skierX: number,
    skierY: number,
    skierZ: number,
    skierScale: number,
    camera: THREE.Camera,
    dtSec: number,
  ): void {
    if (this.timerSec <= 0) {
      if (this.mesh.visible) {
        this.mesh.visible = false;
      }
      return;
    }

    const dt = Number.isFinite(dtSec) && dtSec > 0 ? dtSec : 0;
    const elapsed = clamp(BURST_DURATION_SEC - this.timerSec, 0, BURST_DURATION_SEC);
    const normT = elapsed / BURST_DURATION_SEC;

    const anchorY = skierY + 1.15 * skierScale;
    _toCam.set(
      camera.position.x - skierX,
      camera.position.y - anchorY,
      camera.position.z - skierZ,
    );
    const lenSq = _toCam.lengthSq();
    if (lenSq > 1e-6) {
      _toCam.multiplyScalar((0.35 * skierScale) / Math.sqrt(lenSq));
    } else {
      _toCam.set(0, 0, 0.35 * skierScale);
    }

    this.rootGroup.position.set(skierX + _toCam.x, anchorY + _toCam.y, skierZ + _toCam.z);
    this.rootGroup.quaternion.copy(camera.quaternion);
    this.rootGroup.rotateZ(this.rollJitterRad);

    const punchSplit = 0.075 / BURST_DURATION_SEC;
    let burstScale: number;
    if (normT < punchSplit) {
      const u = normT / punchSplit;
      const easeOut = 1 - (1 - u) * (1 - u);
      burstScale = 0.62 + (1.06 - 0.62) * easeOut;
    } else {
      const u = (normT - punchSplit) / (1 - punchSplit);
      burstScale = 1.06 + (1.18 - 1.06) * u;
    }
    this.rootGroup.scale.setScalar(burstScale * skierScale);

    if (normT <= 0.55) {
      this.material.opacity = 0.95;
    } else {
      const fadeU = clamp((normT - 0.55) / 0.45, 0, 1);
      this.material.opacity = 0.95 * (1 - fadeU * fadeU);
    }
    this.mesh.visible = true;

    this.timerSec = Math.max(0, this.timerSec - dt);
    if (this.timerSec === 0) {
      this.material.opacity = 0;
      this.mesh.visible = false;
    }
  }

  dispose(): void {
    this.gfx.disposeObject(this.rootGroup);
  }
}
