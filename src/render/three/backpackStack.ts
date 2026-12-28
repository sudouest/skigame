import * as THREE from 'three';
import { resolvePresentTier } from '../../content/presents';
import { clampFinite, damp, finiteOr } from '../../core/math';
import type { ReadonlySimState } from '../../sim/contracts';
import type { GraphicsUtils } from './graphicsUtils';
import {
  PRESENT_VISUAL_METRICS,
  type PresentModelAssets,
} from './models/presentModels';
import { PresentTierInstancedPool } from './presentTierPool';
import type { SharedToonMaterials } from './toonMaterials';

const MAX_STACK_SLOTS = 24;
const FULL_BUMP_DURATION_SEC = 0.30;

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
  private fullBlend = 0;
  private fullBumpTimerSec = 0;
  private fullBumpDir = 1;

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

  triggerFullBump(dirSign?: number): void {
    this.fullBumpTimerSec = FULL_BUMP_DURATION_SEC;
    if (dirSign !== undefined && Number.isFinite(dirSign) && dirSign !== 0) {
      this.fullBumpDir = dirSign >= 0 ? 1 : -1;
    } else {
      this.fullBumpDir = -this.fullBumpDir;
    }
  }

  reset(): void {
    this.popTimers.fill(0);
    this.lastCarriedCount = 0;
    this.fullBlend = 0;
    this.fullBumpTimerSec = 0;
    this.fullBumpDir = 1;
  }

  sync(simState: ReadonlySimState, frameDtSec: number): void {
    const carriedCount = Math.min(simState.carriedCount, MAX_STACK_SLOTS);
    const isFull =
      simState.maxCarryCapacity > 0 && simState.carriedCount >= simState.maxCarryCapacity;
    if (carriedCount > this.lastCarriedCount) {
      for (let i = this.lastCarriedCount; i < carriedCount; i++) {
        this.popTimers[i] = 0.28;
      }
      if (isFull) {
        this.fullBumpTimerSec = Math.max(this.fullBumpTimerSec, 0.22);
      }
    }
    this.lastCarriedCount = carriedCount;

    const dt = simState.paused ? 0 : clampFinite(frameDtSec, 0, 0.25, 0);
    const fullTarget = isFull ? 1 : 0;
    if (dt === 0) {
      if (simState.tickCount === 0 || !simState.paused) {
        this.fullBlend = fullTarget;
      }
    } else {
      this.fullBlend = damp(this.fullBlend, fullTarget, 10.0, dt);
      if (Math.abs(fullTarget - this.fullBlend) < 1e-3) {
        this.fullBlend = fullTarget;
      }
    }

    let bumpPhase = 0;
    let bumpDecay = 0;
    if (this.fullBumpTimerSec > 0) {
      bumpPhase = (FULL_BUMP_DURATION_SEC - this.fullBumpTimerSec) / FULL_BUMP_DURATION_SEC;
      bumpDecay = 1 - bumpPhase;
      if (dt > 0) {
        this.fullBumpTimerSec = Math.max(0, this.fullBumpTimerSec - dt);
      }
    }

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

      const teeterAmp = 0.025 + this.fullBlend * (0.018 + tierSlot * 0.008);
      const teeterRoll =
        this.fullBlend * Math.sin(elapsed * 5.2 + tierSlot * 0.5) * (0.025 + tierSlot * 0.018);

      let bumpX = 0;
      let bumpRoll = 0;
      let bumpScaleY = 1;
      let bumpScaleXZ = 1;
      if (bumpDecay > 0) {
        const waveArg = bumpPhase * Math.PI * 3.0 - tierSlot * 0.45;
        const wiggle = Math.sin(waveArg) * bumpDecay * this.fullBumpDir;
        bumpX = wiggle * (0.032 + tierSlot * 0.014);
        bumpRoll = -wiggle * (0.045 + tierSlot * 0.02);
        const squash = Math.sin(bumpPhase * Math.PI * 2.0 - tierSlot * 0.25) * 0.11 * bumpDecay;
        bumpScaleY = 1 - squash;
        bumpScaleXZ = 1 + squash * 0.55;
      }

      const swayX =
        colOffsetX -
        Math.sin(elapsed * 4.5 + tierSlot * 0.6) * teeterAmp +
        carveSway * tierSlot * 0.12 +
        bumpX;
      const z = 0.08 + tierSlot * 0.03;

      const s = metrics.backpackScale * (1 + popPhase);
      _pos.set(swayX, y, z);
      _euler.set(
        0.08 * tierSlot,
        (i % 3 - 1) * 0.16,
        -carveSway * 0.25 + teeterRoll + bumpRoll,
        'YXZ',
      );
      _quat.setFromEuler(_euler);
      _scale.set(s * bumpScaleXZ, s * bumpScaleY, s * bumpScaleXZ);
      _mat4.compose(_pos, _quat, _scale);

      this.pool.push(tier, _mat4);
    }

    this.pool.endFrame();
  }
}
