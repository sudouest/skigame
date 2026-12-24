import * as THREE from 'three';
import { PRESENT_TIERS } from '../../content/presents';
import type { PresentTier } from '../../content/types';
import { markAttributeUploadRange, type GraphicsUtils } from './graphicsUtils';
import { createPresentModelAssets, type PresentModelAssets } from './models/presentModels';
import type { SharedToonMaterials } from './toonMaterials';

export interface PresentTierPoolOptions {
  readonly labelPrefix: string;
  readonly capacity: number;
  readonly castShadow: boolean;
}

/** Shared 5-tier present `InstancedMesh` pool (`frustumCulled = false`) with partial GPU upload ranges. */
export class PresentTierInstancedPool {
  readonly meshes: Readonly<Record<PresentTier, THREE.InstancedMesh>>;
  private readonly capacity: number;
  private readonly counts: Record<PresentTier, number> = { common: 0, uncommon: 0, classic: 0, rare: 0, deluxe: 0 };

  constructor(
    gfx: GraphicsUtils,
    materials: SharedToonMaterials,
    presentAssets: PresentModelAssets | undefined,
    parent: THREE.Object3D,
    opts: PresentTierPoolOptions,
  ) {
    this.capacity = opts.capacity;
    const resolved = presentAssets ?? createPresentModelAssets(gfx, materials);
    const meshMap = {} as Record<PresentTier, THREE.InstancedMesh>;
    for (let i = 0; i < PRESENT_TIERS.length; i++) {
      const tier = PRESENT_TIERS[i]!;
      const mesh = gfx.createInstancedMesh(resolved.geometries[tier], resolved.carriedMaterials[tier], opts.capacity, `${opts.labelPrefix}_${tier}`);
      mesh.frustumCulled = false;
      mesh.receiveShadow = false;
      mesh.castShadow = opts.castShadow;
      mesh.count = 0;
      parent.add(mesh);
      meshMap[tier] = mesh;
    }
    this.meshes = meshMap;
  }

  beginFrame(): void {
    for (let i = 0; i < PRESENT_TIERS.length; i++) this.counts[PRESENT_TIERS[i]!] = 0;
  }

  push(tier: PresentTier, matrix: THREE.Matrix4): void {
    const dst = this.counts[tier];
    if (dst < this.capacity) {
      this.meshes[tier].setMatrixAt(dst, matrix);
      this.counts[tier] = dst + 1;
    }
  }

  endFrame(): void {
    for (let i = 0; i < PRESENT_TIERS.length; i++) {
      const tier = PRESENT_TIERS[i]!;
      const count = this.counts[tier];
      const mesh = this.meshes[tier];
      mesh.count = count;
      if (count > 0) markAttributeUploadRange(mesh.instanceMatrix, 0, count * 16);
    }
  }
}
