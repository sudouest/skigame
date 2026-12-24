import { clampFinite } from '../../core/math';
import type { ReadonlySimState } from '../../sim/contracts';
import { createEl, createHtmlEl } from '../domUtils';
import { computeRatio01 } from '../hudFormatting';
import { svgUse } from '../svgSpriteSheet';
import type { OverlayMode } from '../types';

export class WipeoutBannerView {
  readonly el: HTMLDivElement;

  private readonly titleEl: HTMLDivElement;
  private readonly subEl: HTMLDivElement;
  private readonly fillEl: HTMLDivElement;
  private readonly heliEl: HTMLDivElement;

  private lastBannerMode: 'none' | 'wipeout' | 'airlift' = 'none';
  private lastProgQ = -1;
  private lastHeliProgQ = -1;
  private lastSubAirlift: boolean | null = null;

  constructor(doc: Document) {
    this.el = createEl(doc, 'div', 'sg-wipeout-banner sg-hidden');
    this.el.dataset.mode = 'wipeout';
    this.titleEl = createEl(doc, 'div', 'sg-wipeout-title', 'Wipeout!');
    this.subEl = createEl(doc, 'div', 'sg-wipeout-sub', 'Back on your skis soon...');

    const barWrap = createEl(doc, 'div', 'sg-wipeout-bar-wrap');
    const bar = createEl(doc, 'div', 'sg-wipeout-bar');
    this.fillEl = createEl(doc, 'div', 'sg-wipeout-fill');
    bar.appendChild(this.fillEl);
    this.heliEl = createHtmlEl(doc, 'div', 'sg-wipeout-heli', svgUse('sg-sym-heli'));
    barWrap.append(bar, this.heliEl);
    this.el.append(this.titleEl, this.subEl, barWrap);
  }

  reset(): void {
    this.lastProgQ = -1;
    this.lastHeliProgQ = -1;
    this.lastSubAirlift = null;
  }

  update(simState: ReadonlySimState, overlayMode: OverlayMode): void {
    const tr = simState.campaign.transition;
    const bannerMode: 'none' | 'wipeout' | 'airlift' =
      overlayMode !== 'playing' || (tr.active && tr.theme === 'whiteout_angels')
        ? 'none'
        : simState.skierState === 'airlift'
          ? 'airlift'
          : simState.skierState === 'wipeout'
            ? 'wipeout'
            : 'none';

    if (bannerMode !== this.lastBannerMode) {
      this.lastBannerMode = bannerMode;
      this.lastSubAirlift = null;
      this.el.classList.toggle('sg-hidden', bannerMode === 'none');
      if (bannerMode === 'airlift') {
        this.el.dataset.mode = 'airlift';
        this.titleEl.textContent = 'Helicopter Rescue!';
        this.subEl.textContent = 'Airlifting back to trail — clock ticking!';
      } else if (bannerMode === 'wipeout') {
        this.el.dataset.mode = 'wipeout';
        this.titleEl.textContent = 'Wipeout!';
      }
    }

    if (bannerMode === 'airlift') {
      const progQ = Math.round(clampFinite(simState.airlift.progress, 0, 1) * 1000);
      if (progQ !== this.lastProgQ) {
        this.lastProgQ = progQ;
        this.fillEl.style.transform = `scaleX(${progQ / 1000})`;
      }
      if (progQ !== this.lastHeliProgQ) {
        this.lastHeliProgQ = progQ;
        this.heliEl.style.transform = `translate3d(${progQ / 10}%, 0, 0)`;
      }
    } else if (bannerMode === 'wipeout') {
      const airliftInbound = Boolean(simState.airlift.active);
      if (airliftInbound !== this.lastSubAirlift) {
        this.lastSubAirlift = airliftInbound;
        this.subEl.textContent = airliftInbound
          ? 'Rescue flare lit — chopper inbound!'
          : 'Back on your skis soon...';
      }
      const prog = 1 - computeRatio01(simState.wipeoutTimerSec, simState.wipeoutDurationSec);
      const progQ = Math.round(prog * 1000);
      if (progQ !== this.lastProgQ) {
        this.lastProgQ = progQ;
        this.fillEl.style.transform = `scaleX(${progQ / 1000})`;
      }
    }
  }
}
