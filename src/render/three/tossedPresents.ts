import * as THREE from 'three';
import { PRESENT_TIERS, resolvePresentTier } from '../../content/presents';
import type { PresentTier } from '../../content/types';
import { clamp, clampFinite, lerp } from '../../core/math';
import type { ReadonlySimState } from '../../sim/contracts';
import { markAttributeUploadRange, type GraphicsUtils } from './graphicsUtils';
import {
  createPresentModelAssets,
  PRESENT_VISUAL_METRICS,
  type PresentModelAssets,
} from './models/presentModels';
import type { SharedToonMaterials } from './toonMaterials';

const MAX_TOSSED_PRESENTS = 64;

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _pivotOffset = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _scale = new THREE.Vector3();

/**
 * Pooled parabolic arc meshes for Delivery Zone gift tosses (`kind === 0`)
 * and wipeout gift scatters (`kind === 1`) across all 5 present tiers, interpolated with `alpha`
 * and rotated cleanly around each tier's visual center of mass.
 */
export class TossedPresents {
  readonly rootGroup: THREE.Group;
  private readonly meshes: Readonly<Record<PresentTier, THREE.InstancedMesh>>;
  private readonly counts: Record<PresentTier, number> = {
    common: 0,
    uncommon: 0,
    classic: 0,
    rare: 0,
    deluxe: 0,
  };

  constructor(
    gfx: GraphicsUtils,
    materials: SharedToonMaterials,
    presentAssets?: PresentModelAssets,
  ) {
    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'TossedPresentsRoot';

    const resolvedAssets = presentAssets ?? createPresentModelAssets(gfx, materials);
    const meshMap = {} as Record<PresentTier, THREE.InstancedMesh>;

    for (let i = 0; i < PRESENT_TIERS.length; i++) {
      const tier = PRESENT_TIERS[i]!;
      const mesh = gfx.createInstancedMesh(
        resolvedAssets.geometries[tier],
        resolvedAssets.carriedMaterials[tier],
        MAX_TOSSED_PRESENTS,
        `TossedPresents_${tier}`,
      );
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.count = 0;
      this.rootGroup.add(mesh);
      meshMap[tier] = mesh;
    }

    this.meshes = meshMap;
  }

  sync(simState: ReadonlySimState, alpha: number): void {
    const t = clampFinite(alpha, 0, 1, 1);
    const tossed = simState.entities.tossedPresents;

    for (let i = 0; i < PRESENT_TIERS.length; i++) {
      this.counts[PRESENT_TIERS[i]!] = 0;
    }

    for (let i = 0; i < tossed.count; i++) {
      const px = lerp(tossed.prevPosX[i]!, tossed.posX[i]!, t);
      const py = lerp(tossed.prevPosY[i]!, tossed.posY[i]!, t);
      const pz = lerp(tossed.prevPosZ[i]!, tossed.posZ[i]!, t);
      const spin = lerp(tossed.prevSpinRad[i]!, tossed.spinRad[i]!, t);
      const prog = clamp(tossed.progress[i]!, 0, 1);
      const isScatter = tossed.kind[i]! === 1;

      const tier = resolvePresentTier(tossed.defIds[i]);
      const metrics = PRESENT_VISUAL_METRICS[tier];

      // Pop-out & shrink cleanly at arc end
      const arcScale = isScatter
        ? lerp(0.85, 0.35, prog)
        : 0.65 + Math.sin(prog * Math.PI) * 0.45;
      const finalScale = arcScale * metrics.tossedScale;

      _euler.set(spin * (isScatter ? 1.4 : 0.6), spin, isScatter ? spin * 0.8 : 0, 'YXZ');
      _quat.setFromEuler(_euler);
      // Offset local origin y = 0 around the rotated center of mass so tall tiers tumble cleanly
      _pivotOffset.set(0, metrics.centerY * finalScale, 0).applyQuaternion(_quat);
      _pos.set(px - _pivotOffset.x, py - _pivotOffset.y, pz - _pivotOffset.z);
      _scale.setScalar(finalScale);
      _mat4.compose(_pos, _quat, _scale);

      const dst = this.counts[tier];
      if (dst < MAX_TOSSED_PRESENTS) {
        this.meshes[tier].setMatrixAt(dst, _mat4);
        this.counts[tier] = dst + 1;
      }
    }

    for (let i = 0; i < PRESENT_TIERS.length; i++) {
      const tier = PRESENT_TIERS[i]!;
      const mesh = this.meshes[tier];
      const count = this.counts[tier];
      mesh.count = count;
      if (count > 0) {
        markAttributeUploadRange(mesh.instanceMatrix, 0, count * 16);
      }
    }
  }
}
