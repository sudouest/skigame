import { clamp, positiveFiniteOr, smoothstep } from '../../core/math';
import type { SimEventMap } from '../../sim/contracts';
import { createEl, createHtmlEl } from '../domUtils';
import { formatDeliveryScrollCallout } from '../hudFormatting';
import { svgUse } from '../svgSpriteSheet';
import type { ProjectedScreenPoint, WorldToScreenProjector } from '../types';

const DELIVERY_POPUP_POOL_SIZE = 4;

interface PooledDeliverySlot {
  readonly el: HTMLDivElement;
  readonly pointsEl: HTMLSpanElement;
  readonly timeRowEl: HTMLDivElement;
  readonly timeEl: HTMLSpanElement;
  active: boolean;
  worldX: number;
  worldY: number;
  worldZ: number;
  elapsedSec: number;
  durationSec: number;
  anchorScreenX: number;
  anchorScreenY: number;
  hasProjected: boolean;
}

export class DeliveryPopupPool {
  readonly el: HTMLDivElement;

  private readonly prefersReducedMotion: boolean;
  private readonly slots: PooledDeliverySlot[] = [];
  private readonly projScratch: ProjectedScreenPoint = { x: 0, y: 0, visible: false };
  private viewportW = 1280;
  private viewportH = 720;
  private cursor = 0;
  private lastVisible = false;

  constructor(doc: Document, prefersReducedMotion: boolean) {
    this.prefersReducedMotion = prefersReducedMotion;
    this.el = createEl(doc, 'div', 'sg-world-popups sg-hidden');
    const sparklesSvg = svgUse('sg-sym-delivery-sparkles');
    const sunSvg = svgUse('sg-sym-delivery-sun');

    for (let i = 0; i < DELIVERY_POPUP_POOL_SIZE; i++) {
      const slotEl = createEl(doc, 'div', 'sg-world-delivery sg-hidden');
      const pointsEl = createEl(doc, 'span', 'sg-world-delivery-points');
      const timeRowEl = createEl(doc, 'div', 'sg-world-delivery-time-row');
      const timeEl = createEl(doc, 'span', 'sg-world-delivery-time');
      timeRowEl.append(createHtmlEl(doc, 'span', 'sg-world-delivery-sun', sunSvg), timeEl);
      slotEl.append(
        createEl(doc, 'div', 'sg-world-delivery-glow'),
        createHtmlEl(doc, 'div', 'sg-world-delivery-sparkles', sparklesSvg),
        pointsEl,
        timeRowEl,
      );
      this.el.appendChild(slotEl);
      this.slots.push({
        el: slotEl,
        pointsEl,
        timeRowEl,
        timeEl,
        active: false,
        worldX: 0,
        worldY: 0,
        worldZ: 0,
        elapsedSec: 0,
        durationSec: 1.35,
        anchorScreenX: 0,
        anchorScreenY: 0,
        hasProjected: false,
      });
    }
  }

  setViewportSize(widthPx: number, heightPx: number): void {
    this.viewportW = positiveFiniteOr(widthPx, this.viewportW);
    this.viewportH = positiveFiniteOr(heightPx, this.viewportH);
  }

  spawn(ev: SimEventMap['PRESENT_DELIVERED']): void {
    const callout = formatDeliveryScrollCallout(ev);
    let slot: PooledDeliverySlot | undefined;
    for (let i = 0; i < this.slots.length; i++) {
      if (!this.slots[i]!.active) {
        slot = this.slots[i]!;
        break;
      }
    }
    if (!slot) {
      slot = this.slots[this.cursor++ % this.slots.length]!;
    }
    slot.active = true;
    slot.worldX = ev.worldX;
    slot.worldY = ev.worldY + 2.5;
    slot.worldZ = ev.worldZ;
    slot.elapsedSec = 0;
    slot.durationSec = callout.durationSec;
    slot.hasProjected = false;

    slot.pointsEl.textContent = callout.pointsText;
    slot.timeEl.textContent = callout.timeText;
    slot.timeRowEl.classList.toggle('sg-hidden', callout.timeText.length === 0);
    slot.el.style.opacity = '0';
    slot.el.classList.remove('sg-hidden');
  }

  shiftAnchors(dx: number, dy: number, dz: number): void {
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      if (!slot.active || slot.hasProjected) continue;
      slot.worldX -= dx;
      slot.worldY -= dy;
      slot.worldZ -= dz;
    }
  }

  reset(): void {
    this.cursor = 0;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      slot.active = false;
      slot.hasProjected = false;
      slot.el.style.opacity = '0';
      slot.el.classList.add('sg-hidden');
    }
  }

  update(
    visible: boolean,
    dt: number,
    projectWorldToScreen: WorldToScreenProjector | undefined,
  ): void {
    if (visible !== this.lastVisible) {
      this.lastVisible = visible;
      this.el.classList.toggle('sg-hidden', !visible);
    }

    let anyActive = false;
    for (let i = 0; i < this.slots.length; i++) {
      if (this.slots[i]!.active) {
        anyActive = true;
        break;
      }
    }
    if (!anyActive) return;

    const vw = this.viewportW;
    const vh = this.viewportH;
    const minX = 64;
    const maxX = Math.max(minX, vw - 64);
    const minY = 96;
    const maxY = Math.max(minY, vh - 120);

    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      if (!slot.active) continue;
      slot.elapsedSec += dt;
      if (slot.elapsedSec >= slot.durationSec) {
        slot.active = false;
        slot.hasProjected = false;
        slot.el.style.opacity = '0';
        slot.el.classList.add('sg-hidden');
        continue;
      }

      if (!slot.hasProjected) {
        if (projectWorldToScreen) {
          const ok =
            projectWorldToScreen(slot.worldX, slot.worldY, slot.worldZ, this.projScratch) &&
            this.projScratch.visible;
          if (!ok) {
            slot.el.style.opacity = '0';
            continue;
          }
          slot.anchorScreenX = clamp(this.projScratch.x, minX, maxX);
          slot.anchorScreenY = clamp(this.projScratch.y, minY, maxY);
          slot.hasProjected = true;
        } else {
          slot.anchorScreenX = vw * 0.5;
          slot.anchorScreenY = clamp(vh * 0.42, minY, maxY);
          slot.hasProjected = true;
        }
      }

      const u = clamp(slot.elapsedSec / slot.durationSec, 0, 1);
      const alpha = clamp(smoothstep(0, 0.1, u) * (1 - smoothstep(0.58, 1.0, u)), 0, 1);
      const scale = this.prefersReducedMotion
        ? 1
        : u < 0.1
          ? 0.72 + 0.36 * (u / 0.1)
          : u < 0.22
            ? 1.08 - 0.08 * ((u - 0.1) / 0.12)
            : 1.0;

      slot.el.style.opacity = alpha.toFixed(3);
      slot.el.style.transform = `translate3d(${slot.anchorScreenX.toFixed(1)}px, ${slot.anchorScreenY.toFixed(1)}px, 0) translate(-50%, -100%) scale(${scale.toFixed(3)})`;
    }
  }
}
