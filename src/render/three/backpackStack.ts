import * as THREE from 'three';
import { resolvePresentTier } from '../../content/presents';
import { clampFinite, finiteOr } from '../../core/math';
import type { ReadonlySimState } from '../../sim/contracts';
import type { GraphicsUtils } from './graphicsUtils';
import {
  PRESENT_VISUAL_METRICS,
  type PresentModelAssets,
} from './models/presentModels';
import { PresentTierInstancedPool } from './presentTierPool';
import type { SharedToonMaterials } from './toonMaterials';

const MAX_STACK_SLOTS = 24;

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _scale = new THREE.Vector3();

/**
 * Diegetic 5-tier present stack attached to the skier's `backpackAnchor`.
 * Reuses shared present geometries and textured toon materials via 5 `InstancedMesh` pools
 * (`frustumCulled = false`) with zero material cloning and zero per-frame allocations.
 */
export class BackpackStack {
  private readonly pool: PresentTierInstancedPool;
  private readonly popTimers = new Float32Array(MAX_STACK_SLOTS);
  private lastCarriedCount = 0;

  constructor(
    gfx: GraphicsUtils,
    materials: SharedToonMaterials,
    presentAssets: PresentModelAssets | undefined,
    backpackAnchor: THREE.Group,
  ) {
    this.pool = new PresentTierInstancedPool(gfx, materials, presentAssets, backpackAnchor, {
      labelPrefix: 'BackpackStack',
      capacity: MAX_STACK_SLOTS,
      castShadow: true,
    });
  }

  triggerPickupPop(slotIndex: number): void {
    if (slotIndex >= 0 && slotIndex < MAX_STACK_SLOTS) {
      this.popTimers[slotIndex] = 0.28;
    }
  }

  sync(simState: ReadonlySimState, frameDtSec: number): void {
    const carriedCount = Math.min(simState.carriedCount, MAX_STACK_SLOTS);
    if (carriedCount > this.lastCarriedCount) {
      for (let i = this.lastCarriedCount; i < carriedCount; i++) {
        this.popTimers[i] = 0.28;
      }
    }
    this.lastCarriedCount = carriedCount;

    const dt = simState.paused ? 0 : clampFinite(frameDtSec, 0, 0.25, 0);
    const carveSway = clampFinite(simState.currSkier.carveAngleRad * 0.16, -0.35, 0.35, 0);
    const elapsed = finiteOr(simState.elapsedSec, 0);

    this.pool.beginFrame();

    const twoCol = carriedCount > 6;
    let colY0 = 0;
    let colY1 = 0;

    for (let i = 0; i < carriedCount; i++) {
      const timer = this.popTimers[i]!;
      if (timer > 0) {
        this.popTimers[i] = Math.max(0, timer - dt);
      }
      const popPhase = timer > 0 ? Math.sin((1 - timer / 0.28) * Math.PI) * 0.28 : 0;

      const tier = resolvePresentTier(simState.carriedPresentDefIds[i]);
      const metrics = PRESENT_VISUAL_METRICS[tier];

      const colIdx = twoCol ? (i & 1) : 0;
      const colOffsetX = twoCol ? colIdx * 0.34 - 0.17 : 0;
      const tierSlot = twoCol ? (i >> 1) : i;
      const y = colIdx === 0 ? colY0 : colY1;
      if (colIdx === 0) {
        colY0 += metrics.backpackStackStepM;
      } else {
        colY1 += metrics.backpackStackStepM;
      }

      const swayX = colOffsetX - Math.sin(elapsed * 4.5 + tierSlot * 0.6) * 0.025 + carveSway * tierSlot * 0.12;
      const z = 0.08 + tierSlot * 0.03;

      const s = metrics.backpackScale * (1 + popPhase);
      _pos.set(swayX, y, z);
      _euler.set(0.08 * tierSlot, (i % 3 - 1) * 0.16, -carveSway * 0.25, 'YXZ');
      _quat.setFromEuler(_euler);
      _scale.setScalar(s);
      _mat4.compose(_pos, _quat, _scale);

      this.pool.push(tier, _mat4);
    }

    this.pool.endFrame();
  }
}
