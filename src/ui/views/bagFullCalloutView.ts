import { resolveSkierVisualScale } from '../../content/visibilityTuning';
import { clamp, positiveFiniteOr, smoothstep } from '../../core/math';
import type { ReadonlySimState } from '../../sim/contracts';
import { createEl, setAttr } from '../domUtils';
import type { ProjectedScreenPoint, WorldToScreenProjector } from '../types';

export const BAG_FULL_COOLDOWN_SEC = 1.6;
export const DELIVERY_HINT_COOLDOWN_SEC = 4.5;
const FILLED_DURATION_SEC = 1.45;
const BLOCKED_DURATION_SEC = 1.05;
const DELIVERY_HINT_DURATION_SEC = 1.9;
const SKIER_CALLOUT_MIN_OFFSET_M = 2.55;
const BACKPACK_BASE_Y_LOCAL = 0.98;
const BACKPACK_ROW_STEP_LOCAL = 0.36;
const BACKPACK_TOP_CLEARANCE_LOCAL = 0.44;

function computeCalloutAnchorOffsetM(carriedCount: number): number {
  const safeCount = Math.max(0, Math.floor(Number.isFinite(carriedCount) ? carriedCount : 0));
  const rows = safeCount > 6 ? Math.ceil(safeCount * 0.5) : safeCount;
  const stackTopM =
    (BACKPACK_BASE_Y_LOCAL + rows * BACKPACK_ROW_STEP_LOCAL + BACKPACK_TOP_CLEARANCE_LOCAL) *
    resolveSkierVisualScale();
  return Math.max(SKIER_CALLOUT_MIN_OFFSET_M, stackTopM);
}

type BagFullMode = 'filled' | 'blocked' | 'delivery-hint';

/**
 * Pooled world-space storybook "Bag Full!" / first-delivery hint badge anchored dynamically above the skier.
 * Zero per-frame DOM allocations; clears immediately on delivery or when capacity opens up.
 */
export class BagFullCalloutView {
  readonly el: HTMLDivElement;

  private readonly prefersReducedMotion: boolean;
  private readonly calloutEl: HTMLDivElement;
  private readonly badgeEl: HTMLDivElement;
  private readonly titleEl: HTMLSpanElement;
  private readonly subEl: HTMLSpanElement;
  private readonly projScratch: ProjectedScreenPoint = { x: 0, y: 0, visible: false };

  private viewportW = 1280;
  private viewportH = 720;
  private active = false;
  private mode: BagFullMode = 'blocked';
  private elapsedSec = 0;
  private durationSec = BLOCKED_DURATION_SEC;
  private cooldownRemainingSec = 0;
  private deliveryHintCooldownSec = 0;
  private lastLayerVisible = false;
  private lastOpacityQ = -1;
  private lastTransform = '';

  constructor(doc: Document, prefersReducedMotion: boolean) {
    this.prefersReducedMotion = prefersReducedMotion;
    this.el = createEl(doc, 'div', 'sg-bagfull-layer sg-hidden');
    this.calloutEl = createEl(doc, 'div', 'sg-world-bagfull sg-hidden');
    this.calloutEl.dataset.kind = 'blocked';
    setAttr(this.calloutEl, 'aria-live', 'polite');

    this.badgeEl = createEl(doc, 'div', 'sg-world-bagfull-badge');
    this.titleEl = createEl(doc, 'span', 'sg-world-bagfull-title', 'Bag Full!');
    this.subEl = createEl(doc, 'span', 'sg-world-bagfull-sub sg-hidden', 'Deliver!');
    this.badgeEl.append(this.titleEl, this.subEl);
    this.calloutEl.appendChild(this.badgeEl);
    this.el.appendChild(this.calloutEl);
  }

  setViewportSize(widthPx: number, heightPx: number): void {
    this.viewportW = positiveFiniteOr(widthPx, this.viewportW);
    this.viewportH = positiveFiniteOr(heightPx, this.viewportH);
  }

  triggerFilled(): void {
    this.mode = 'filled';
    this.durationSec = FILLED_DURATION_SEC;
    this.elapsedSec = 0;
    this.active = true;
    this.cooldownRemainingSec = BAG_FULL_COOLDOWN_SEC;
    this.calloutEl.dataset.kind = 'filled';
    this.titleEl.textContent = 'Bag Full!';
    this.subEl.textContent = 'Deliver!';
    this.subEl.classList.remove('sg-hidden');
    this.calloutEl.style.opacity = '0';
    this.lastOpacityQ = 0;
    this.lastTransform = '';
    this.calloutEl.classList.remove('sg-hidden');
  }

  triggerBlocked(): void {
    if (this.cooldownRemainingSec > 0) return;
    this.mode = 'blocked';
    this.durationSec = BLOCKED_DURATION_SEC;
    this.elapsedSec = 0;
    this.active = true;
    this.cooldownRemainingSec = BAG_FULL_COOLDOWN_SEC;
    this.calloutEl.dataset.kind = 'blocked';
    this.titleEl.textContent = 'Bag Full!';
    this.subEl.classList.add('sg-hidden');
    this.calloutEl.style.opacity = '0';
    this.lastOpacityQ = 0;
    this.lastTransform = '';
    this.calloutEl.classList.remove('sg-hidden');
  }

  triggerDeliveryHint(): void {
    if (this.active && (this.mode === 'filled' || this.mode === 'blocked')) return;
    if (this.deliveryHintCooldownSec > 0) return;
    this.mode = 'delivery-hint';
    this.durationSec = DELIVERY_HINT_DURATION_SEC;
    this.elapsedSec = 0;
    this.active = true;
    this.deliveryHintCooldownSec = DELIVERY_HINT_COOLDOWN_SEC;
    this.calloutEl.dataset.kind = 'delivery-hint';
    this.titleEl.textContent = 'Deliver gifts for points';
    this.subEl.textContent = 'Ski near kids to deliver';
    this.subEl.classList.remove('sg-hidden');
    this.calloutEl.style.opacity = '0';
    this.lastOpacityQ = 0;
    this.lastTransform = '';
    this.calloutEl.classList.remove('sg-hidden');
  }

  clearDeliveryHint(): void {
    if (this.active && this.mode === 'delivery-hint') {
      this.hideImmediate();
    }
    this.deliveryHintCooldownSec = 0;
  }

  clearOnDelivery(): void {
    this.hideImmediate();
    this.cooldownRemainingSec = 0;
    this.deliveryHintCooldownSec = 0;
  }

  reset(): void {
    this.hideImmediate();
    this.cooldownRemainingSec = 0;
    this.deliveryHintCooldownSec = 0;
  }

  update(
    simState: ReadonlySimState,
    visible: boolean,
    dt: number,
    projectWorldToScreen: WorldToScreenProjector | undefined,
  ): void {
    if (dt > 0) {
      if (this.cooldownRemainingSec > 0) {
        this.cooldownRemainingSec = Math.max(0, this.cooldownRemainingSec - dt);
      }
      if (this.deliveryHintCooldownSec > 0) {
        this.deliveryHintCooldownSec = Math.max(0, this.deliveryHintCooldownSec - dt);
      }
    }

    if (simState.maxCarryCapacity > 0 && simState.carriedCount < simState.maxCarryCapacity) {
      if (this.cooldownRemainingSec > 0) {
        this.cooldownRemainingSec = 0;
      }
      if (this.active && this.mode !== 'delivery-hint') {
        this.hideImmediate();
      }
    }
    if (this.active && this.mode === 'delivery-hint' && simState.carriedCount <= 0) {
      this.hideImmediate();
    }

    const showLayer = visible && this.active;
    if (showLayer !== this.lastLayerVisible) {
      this.lastLayerVisible = showLayer;
      this.el.classList.toggle('sg-hidden', !showLayer);
    }

    if (!this.active) return;

    if (dt > 0) {
      this.elapsedSec += dt;
    }
    if (this.elapsedSec >= this.durationSec) {
      this.hideImmediate();
      return;
    }

    let screenX = this.viewportW * 0.5;
    let screenY = this.viewportH * 0.42;
    if (projectWorldToScreen) {
      const anchorOffsetM = computeCalloutAnchorOffsetM(simState.carriedCount);
      const ok =
        projectWorldToScreen(
          simState.currSkier.posX,
          simState.currSkier.posY + anchorOffsetM,
          simState.currSkier.posZ,
          this.projScratch,
        ) && this.projScratch.visible;
      if (!ok) {
        if (this.lastOpacityQ !== 0) {
          this.lastOpacityQ = 0;
          this.calloutEl.style.opacity = '0';
        }
        return;
      }
      screenX = this.projScratch.x;
      screenY = this.projScratch.y;
    }

    const minX = this.mode === 'delivery-hint' ? 116 : 76;
    const maxX = Math.max(minX, this.viewportW - minX);
    const minY = 132;
    const maxY = Math.max(minY, this.viewportH - 120);
    const clampedX = clamp(screenX, minX, maxX);

    const u = clamp(this.elapsedSec / this.durationSec, 0, 1);
    const fadeOutStart = this.mode === 'delivery-hint' ? 0.74 : 0.66;
    const alpha = clamp(smoothstep(0, 0.1, u) * (1 - smoothstep(fadeOutStart, 1.0, u)), 0, 1);
    const opacityQ = Math.round(alpha * 1000);
    if (opacityQ !== this.lastOpacityQ) {
      this.lastOpacityQ = opacityQ;
      this.calloutEl.style.opacity = (opacityQ / 1000).toFixed(3);
    }

    let nextTransform: string;
    if (this.prefersReducedMotion) {
      const clampedY = clamp(screenY, minY, maxY);
      nextTransform = `translate3d(${clampedX.toFixed(1)}px, ${clampedY.toFixed(1)}px, 0) translate(-50%, -100%)`;
    } else {
      const invU = 1 - u;
      const liftY = -24 * (1 - invU * invU * invU);
      const clampedY = clamp(screenY + liftY, minY, maxY);
      const scale =
        u < 0.11
          ? 0.72 + 0.36 * (u / 0.11)
          : u < 0.24
            ? 1.08 - 0.08 * ((u - 0.11) / 0.13)
            : 1.0;

      let tiltDeg = 0;
      let shakeX = 0;
      if (this.mode === 'blocked' && u < 0.48) {
        const decay = 1 - u / 0.48;
        const osc = Math.sin(u * Math.PI * 10.0);
        tiltDeg = osc * 4.5 * decay;
        shakeX = osc * 4.0 * decay;
      }

      nextTransform = `translate3d(${(clampedX + shakeX).toFixed(1)}px, ${clampedY.toFixed(1)}px, 0) translate(-50%, -100%) scale(${scale.toFixed(3)}) rotate(${tiltDeg.toFixed(2)}deg)`;
    }

    if (nextTransform !== this.lastTransform) {
      this.lastTransform = nextTransform;
      this.calloutEl.style.transform = nextTransform;
    }
  }

  private hideImmediate(): void {
    this.active = false;
    this.elapsedSec = 0;
    this.lastOpacityQ = 0;
    this.lastTransform = '';
    this.calloutEl.style.opacity = '0';
    this.calloutEl.classList.add('sg-hidden');
    if (this.lastLayerVisible) {
      this.lastLayerVisible = false;
      this.el.classList.add('sg-hidden');
    }
  }
}
