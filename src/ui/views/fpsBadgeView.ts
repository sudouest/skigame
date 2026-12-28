import { nonNegativeFiniteOr } from '../../core/math';
import { setAttr } from '../domUtils';

export class FpsBadgeView {
  readonly el: HTMLDivElement;

  private lastVisible = false;
  private lastRoundedFps = -1;

  constructor(doc: Document) {
    this.el = doc.createElement('div');
    this.el.className = 'sg-fps-badge sg-hidden';
    this.el.dataset.tier = 'idle';
    this.el.textContent = '-- FPS';
    setAttr(this.el, 'role', 'status');
    setAttr(this.el, 'aria-live', 'off');
    setAttr(this.el, 'aria-label', 'Frames per second');
  }

  update(visible: boolean, fps: number): void {
    if (visible !== this.lastVisible) {
      this.lastVisible = visible;
      this.el.classList.toggle('sg-hidden', !visible);
    }
    if (!visible) return;

    const rounded = Math.round(nonNegativeFiniteOr(fps, 0));
    if (rounded === this.lastRoundedFps) return;
    this.lastRoundedFps = rounded;

    this.el.textContent = rounded > 0 ? `${rounded} FPS` : '-- FPS';
    this.el.dataset.tier =
      rounded >= 50 ? 'good' : rounded >= 30 ? 'warn' : rounded > 0 ? 'low' : 'idle';
  }
}
