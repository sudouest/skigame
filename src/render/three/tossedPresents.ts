import * as THREE from 'three';
import { resolvePresentTier } from '../../content/presents';
import { clamp, clampFinite, lerp } from '../../core/math';
import type { ReadonlySimState } from '../../sim/contracts';
import type { GraphicsUtils } from './graphicsUtils';
import {
  PRESENT_VISUAL_METRICS,
  type PresentModelAssets,
} from './models/presentModels';
import { PresentTierInstancedPool } from './presentTierPool';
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
  private readonly pool: PresentTierInstancedPool;

  constructor(
    gfx: GraphicsUtils,
    materials: SharedToonMaterials,
    presentAssets?: PresentModelAssets,
  ) {
    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'TossedPresentsRoot';
    this.pool = new PresentTierInstancedPool(gfx, materials, presentAssets, this.rootGroup, {
      labelPrefix: 'TossedPresents',
      capacity: MAX_TOSSED_PRESENTS,
      castShadow: false,
    });
  }

  sync(simState: ReadonlySimState, alpha: number): void {
    const t = clampFinite(alpha, 0, 1, 1);
    const tossed = simState.entities.tossedPresents;
    this.pool.beginFrame();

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

      this.pool.push(tier, _mat4);
    }

    this.pool.endFrame();
  }
}
