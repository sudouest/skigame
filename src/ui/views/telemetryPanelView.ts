import { nonNegativeFiniteOr } from '../../core/math';
import { addLabeledValue } from '../domUtils';
import { formatLeakCheckSummary, formatTrianglesCount } from '../hudFormatting';
import type { GameUIUpdateData } from '../types';

export class TelemetryPanelView {
  readonly el: HTMLDivElement;

  private readonly fpsEl: HTMLSpanElement;
  private readonly frameEl: HTMLSpanElement;
  private readonly timingsEl: HTMLSpanElement;
  private readonly canvasEl: HTMLSpanElement;
  private readonly drawsEl: HTMLSpanElement;
  private readonly chunksEl: HTMLSpanElement;
  private readonly rebasesEl: HTMLSpanElement;
  private readonly objsEl: HTMLSpanElement;
  private readonly resEl: HTMLSpanElement;
  private readonly geoTexEl: HTMLSpanElement;
  private readonly leakEl: HTMLSpanElement;

  private lastVisible = false;
  private readonly lastNums = new Int32Array(27).fill(-1);
  private readonly scratch = new Int32Array(27);

  constructor(doc: Document) {
    this.el = doc.createElement('div');
    this.el.className = 'sg-telemetry sg-hidden';
    const title = doc.createElement('div');
    title.className = 'sg-tele-title';
    title.textContent = 'Telemetry & Leak Monitor';
    this.el.appendChild(title);

    const row = (label: string): HTMLSpanElement =>
      addLabeledValue(doc, this.el, 'sg-tele-row', 'span', 'sg-tele-key', 'sg-tele-val', label, '—');

    this.fpsEl = row('FPS');
    this.frameEl = row('CPU (cur/avg)');
    this.timingsEl = row('Sim/Rnd/Strm');
    this.canvasEl = row('Canvas');
    this.drawsEl = row('Draws / Tris');
    this.chunksEl = row('Chunks (act/q)');
    this.rebasesEl = row('Origin Rebases');
    this.objsEl = row('GPU Objects');
    this.resEl = row('GPU Resources');
    this.geoTexEl = row('Geos / Textures');
    this.leakEl = row('Leak Check');
  }

  update(data: GameUIUpdateData): void {
    const visible = data.telemetryVisible;
    if (visible !== this.lastVisible) {
      this.lastVisible = visible;
      this.el.classList.toggle('sg-hidden', !visible);
    }
    if (!visible) return;

    const { profiler, renderStats, leakStatus, simState } = data;
    const displayFps =
      data.displayFps !== undefined && data.displayFps > 0 ? data.displayFps : profiler.fps;
    const t = this.scratch;
    t[0] = Math.round(nonNegativeFiniteOr(displayFps, 0) * 10);
    t[1] = Math.round(nonNegativeFiniteOr(profiler.frameMs, 0) * 100);
    t[2] = Math.round(nonNegativeFiniteOr(profiler.avgFrameMs, 0) * 100);
    t[3] = Math.round(nonNegativeFiniteOr(profiler.simMs, 0) * 100);
    t[4] = Math.round(nonNegativeFiniteOr(profiler.renderMs, 0) * 100);
    t[5] = Math.round(nonNegativeFiniteOr(profiler.streamMs, 0) * 100);
    t[6] = renderStats.drawCalls;
    t[7] = renderStats.triangles;
    t[8] = renderStats.activeChunks;
    t[9] = renderStats.queuedChunks;
    t[10] = simState.rebase.rebaseCount;
    t[11] = renderStats.activeObjects;
    t[12] = renderStats.cachedObjects;
    t[13] = renderStats.activeResources;
    t[14] = renderStats.cachedResources;
    t[15] = renderStats.geometries;
    t[16] = renderStats.textures;
    t[17] = leakStatus.hasRun ? 1 : 0;
    t[18] = leakStatus.totalLeaks;
    t[19] = leakStatus.detachedObjects;
    t[20] = leakStatus.uncollectedResources;
    t[21] = leakStatus.untrackedSceneObjects;
    t[22] = Math.round(nonNegativeFiniteOr(profiler.simSteps, 0));
    t[23] = Math.round(nonNegativeFiniteOr(renderStats.canvasWidth, 0));
    t[24] = Math.round(nonNegativeFiniteOr(renderStats.canvasHeight, 0));
    t[25] = Math.round(nonNegativeFiniteOr(renderStats.pixelRatio, 1) * 100);
    t[26] = renderStats.antialias ? 1 : 0;

    let dirty = false;
    for (let i = 0; i < t.length; i++) {
      if (t[i] !== this.lastNums[i]) {
        this.lastNums[i] = t[i]!;
        dirty = true;
      }
    }
    if (!dirty) return;

    this.fpsEl.textContent = (t[0]! / 10).toFixed(1);
    this.frameEl.textContent = `${(t[1]! / 100).toFixed(2)} / ${(t[2]! / 100).toFixed(2)} ms`;
    this.timingsEl.textContent = `${(t[3]! / 100).toFixed(2)}/${(t[4]! / 100).toFixed(2)}/${(t[5]! / 100).toFixed(2)} (${t[22]}x)`;
    if (t[23]! > 0 && t[24]! > 0) {
      const dprLabel = t[25]! % 100 === 0 ? `${t[25]! / 100}` : (t[25]! / 100).toFixed(2);
      this.canvasEl.textContent = `${t[23]}×${t[24]} @${dprLabel}x${t[26] ? ' AA' : ''}`;
    } else {
      this.canvasEl.textContent = '—';
    }
    this.drawsEl.textContent = `${t[6]} / ${formatTrianglesCount(t[7]!)}`;
    this.chunksEl.textContent = `${t[8]} / ${t[9]}`;
    this.rebasesEl.textContent = `${t[10]}`;
    this.objsEl.textContent = `${t[11]} (${t[12]} cached)`;
    this.resEl.textContent = `${t[13]} (${t[14]} cached)`;
    this.geoTexEl.textContent = `${t[15]} / ${t[16]}`;
    this.leakEl.textContent = formatLeakCheckSummary(leakStatus);
    this.leakEl.classList.toggle('sg-leak-ok', leakStatus.hasRun && leakStatus.totalLeaks === 0);
    this.leakEl.classList.toggle('sg-leak-bad', leakStatus.hasRun && leakStatus.totalLeaks > 0);
  }
}
