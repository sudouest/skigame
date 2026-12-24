import * as THREE from 'three';
import type { GraphicsUtils } from '../graphicsUtils';
import {
  type AtlasTileRect,
  drawTrackedTitleText,
  makeHeadlessFallbackTexture,
  SIGN_FONT_FAMILY,
} from './proceduralModelUtils';

export interface WebFontSignRepaintQueue {
  readonly enqueue: (tex: THREE.Texture, repaint: () => void) => void;
}

function isOutfitFontFaceLoaded(fontSet: FontFaceSet | undefined): boolean {
  if (!fontSet || typeof fontSet[Symbol.iterator] !== 'function') return false;
  for (const face of fontSet) {
    if (!face || face.status !== 'loaded' || typeof face.family !== 'string') continue;
    if (face.family.replace(/['"]/g, '').trim().toLowerCase() !== 'outfit') continue;
    const w = typeof face.weight === 'string' ? face.weight.trim() : '';
    if (!w || w === '800') return true;
    const range = /^(\d+)\s+(\d+)$/.exec(w);
    if (range && Number(range[1]) <= 800 && Number(range[2]) >= 800) return true;
  }
  return false;
}

/** Shared 1-canvas-per-rAF WebFont `'Outfit'` sign repaint queue used by Trail & Chapter gates. */
export function createWebFontSignRepaintQueue(ownerTex?: THREE.Texture): WebFontSignRepaintQueue {
  const fontSet = typeof document !== 'undefined' ? document.fonts : undefined;
  let fontsReady = isOutfitFontFaceLoaded(fontSet);
  let destroyed = false;
  let drainScheduled = false;
  let rafId: number | null = null;
  let onLoadingDone: (() => void) | null = null;
  const pending: Array<{ readonly tex: THREE.Texture; readonly repaint: () => void; disposed: boolean }> = [];

  const detachListener = (): void => {
    if (onLoadingDone && fontSet && typeof fontSet.removeEventListener === 'function') {
      fontSet.removeEventListener('loadingdone', onLoadingDone);
    }
    onLoadingDone = null;
  };

  if (ownerTex) {
    ownerTex.addEventListener('dispose', () => {
      destroyed = true;
      pending.length = 0;
      detachListener();
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      drainScheduled = false;
    });
  }

  const scheduleDrain = (): void => {
    if (destroyed || drainScheduled || pending.length === 0) return;
    if (typeof requestAnimationFrame === 'function') {
      drainScheduled = true;
      rafId = requestAnimationFrame(drainOnePerFrame);
    } else {
      drainOnePerFrame();
    }
  };

  const drainOnePerFrame = (): void => {
    rafId = null;
    drainScheduled = false;
    if (destroyed) return;
    while (pending.length > 0) {
      const entry = pending.shift()!;
      if (entry.disposed) continue;
      entry.repaint();
      entry.tex.needsUpdate = true;
      break;
    }
    if (pending.length > 0) scheduleDrain();
  };

  if (!fontsReady && fontSet && typeof fontSet.load === 'function') {
    const isIterable = typeof fontSet[Symbol.iterator] === 'function';
    void Promise.all([fontSet.load('800 96px Outfit'), fontSet.ready]).then(
      () => {
        if (destroyed) return;
        if (!isIterable || isOutfitFontFaceLoaded(fontSet)) {
          fontsReady = true;
          scheduleDrain();
          return;
        }
        if (typeof fontSet.addEventListener === 'function') {
          onLoadingDone = () => {
            if (destroyed || !isOutfitFontFaceLoaded(fontSet)) return;
            detachListener();
            fontsReady = true;
            scheduleDrain();
          };
          fontSet.addEventListener('loadingdone', onLoadingDone);
        } else {
          fontsReady = true;
          pending.length = 0;
        }
      },
      () => {
        fontsReady = true;
        pending.length = 0;
      },
    );
  }

  return {
    enqueue(tex: THREE.Texture, repaint: () => void): void {
      if (destroyed || fontsReady) return;
      const entry = { tex, repaint, disposed: false };
      tex.addEventListener('dispose', () => {
        entry.disposed = true;
        const idx = pending.indexOf(entry);
        if (idx >= 0) pending.splice(idx, 1);
      });
      pending.push(entry);
    },
  };
}

/** Creates a cached gate sign `CanvasTexture` (or Node fallback) with anisotropy = 8 and WebFont repaint registration. */
export function createGateSignTexture(
  gfx: GraphicsUtils,
  width: number,
  height: number,
  texLabel: string,
  fallbackRgba: readonly [number, number, number, number],
  drawFn: (ctx: CanvasRenderingContext2D) => void,
  repaintQueue: WebFontSignRepaintQueue,
): THREE.Texture {
  if (typeof document === 'undefined') {
    return makeHeadlessFallbackTexture(
      gfx,
      `${texLabel}Fallback`,
      fallbackRgba[0],
      fallbackRgba[1],
      fallbackRgba[2],
      fallbackRgba[3],
    );
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(`Failed to create 2D context for ${texLabel}`);
  drawFn(ctx);

  const canvasTex = new THREE.CanvasTexture(canvas);
  canvasTex.name = texLabel;
  canvasTex.colorSpace = THREE.SRGBColorSpace;
  canvasTex.minFilter = THREE.LinearMipmapLinearFilter;
  canvasTex.magFilter = THREE.LinearFilter;
  canvasTex.generateMipmaps = true;
  canvasTex.anisotropy = 8;
  canvasTex.needsUpdate = true;
  gfx.markAsCache(canvasTex, texLabel);
  repaintQueue.enqueue(canvasTex, () => drawFn(ctx));
  return canvasTex;
}

/** Creates a cached gate sign `MeshBasicMaterial` with 0.55× fog-depth attenuation (`trail-gate-sign-fog-v1`). */
export function createGateSignMaterial(
  gfx: GraphicsUtils,
  texture: THREE.Texture,
  label: string,
): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, map: texture, fog: true });
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <fog_fragment>',
      `#ifdef USE_FOG
          #ifdef FOG_EXP2
            float signFogDepth = vFogDepth * 0.55;
            float fogFactor = 1.0 - exp( - fogDensity * fogDensity * signFogDepth * signFogDepth );
          #else
            float fogFactor = smoothstep( fogNear, fogFar, vFogDepth * 0.55 );
          #endif
          gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
        #endif`,
    );
  };
  mat.customProgramCacheKey = () => 'trail-gate-sign-fog-v1';
  mat.name = label;
  gfx.markAsCache(mat, label);
  return mat;
}

export type PixelPoint = readonly [number, number];

export function contourUVToPixels(
  contourUV: readonly (readonly [number, number])[],
  tile: AtlasTileRect,
): PixelPoint[] {
  const out: PixelPoint[] = [];
  for (let i = 0; i < contourUV.length; i++) {
    const [u, v] = contourUV[i]!;
    out.push([tile.px + u * tile.pw, tile.py + (1 - v) * tile.ph]);
  }
  return out;
}

export function insetContourPixels(pts: readonly PixelPoint[], insetPx: number): PixelPoint[] {
  const n = pts.length;
  const out: PixelPoint[] = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n]!;
    const curr = pts[i]!;
    const next = pts[(i + 1) % n]!;
    const e1x = curr[0] - prev[0];
    const e1y = curr[1] - prev[1];
    const len1 = Math.max(1e-6, Math.hypot(e1x, e1y));
    const n1x = e1y / len1;
    const n1y = -e1x / len1;
    const e2x = next[0] - curr[0];
    const e2y = next[1] - curr[1];
    const len2 = Math.max(1e-6, Math.hypot(e2x, e2y));
    const n2x = e2y / len2;
    const n2y = -e2x / len2;
    const sx = n1x + n2x;
    const sy = n1y + n2y;
    const sLen = Math.hypot(sx, sy);
    const ax = sLen > 1e-6 ? sx / sLen : n1x;
    const ay = sLen > 1e-6 ? sy / sLen : n1y;
    const dist = insetPx / Math.max(0.55, ax * n1x + ay * n1y);
    out.push([curr[0] + ax * dist, curr[1] + ay * dist]);
  }
  return out;
}

export function tracePixelContour(ctx: CanvasRenderingContext2D, pts: readonly PixelPoint[]): void {
  if (pts.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(pts[0]![0], pts[0]![1]);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i]![0], pts[i]![1]);
  }
  ctx.closePath();
}

export function strokeContour(
  ctx: CanvasRenderingContext2D,
  pts: readonly PixelPoint[],
  color: string,
  lineWidth: number,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  tracePixelContour(ctx, pts);
  ctx.stroke();
}

export function paintWalnutPlankFill(
  ctx: CanvasRenderingContext2D,
  tile: AtlasTileRect,
  stops: readonly [string, string, string, string] = ['#3e1d0b', '#562b12', '#47220d', '#301507'],
  secondStop = 0.28,
  bowPx = 6,
): void {
  const woodGrad = ctx.createLinearGradient(tile.px, tile.py, tile.px, tile.py + tile.ph);
  woodGrad.addColorStop(0, stops[0]);
  woodGrad.addColorStop(secondStop, stops[1]);
  woodGrad.addColorStop(0.7, stops[2]);
  woodGrad.addColorStop(1, stops[3]);
  ctx.fillStyle = woodGrad;
  ctx.fillRect(tile.px, tile.py, tile.pw, tile.ph);

  ctx.strokeStyle = 'rgba(22, 9, 3, 0.28)';
  ctx.lineWidth = 3;
  for (let r = 1; r <= 7; r++) {
    const gy = tile.py + (r / 8) * tile.ph;
    const bow = (r % 2 === 0 ? 1 : -1) * bowPx;
    ctx.beginPath();
    ctx.moveTo(tile.px, gy);
    ctx.bezierCurveTo(tile.px + tile.pw * 0.32, gy + bow, tile.px + tile.pw * 0.68, gy - bow, tile.px + tile.pw, gy);
    ctx.stroke();
  }
}

export function drawWoodBackBand(
  ctx: CanvasRenderingContext2D,
  tile: AtlasTileRect,
  fillY: number,
  fillW: number,
  fillH: number,
  grainRows: number,
  bowPx: number,
  strokeColor: string,
): void {
  const grad = ctx.createLinearGradient(tile.px, tile.py, tile.px, tile.py + tile.ph);
  grad.addColorStop(0, '#44220c');
  grad.addColorStop(0.5, '#592d12');
  grad.addColorStop(1, '#311607');
  ctx.fillStyle = grad;
  ctx.fillRect(0, fillY, fillW, fillH);
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 3;
  for (let r = 1; r <= grainRows; r++) {
    const gy = tile.py + (r / (grainRows + 1)) * tile.ph;
    const bow = r % 2 === 0 ? bowPx : -bowPx;
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.bezierCurveTo(fillW * 0.31, gy + bow, fillW * 0.69, gy - bow, fillW, gy);
    ctx.stroke();
  }
}

export function drawSignTitleLayers(
  ctx: CanvasRenderingContext2D,
  displayText: string,
  startX: number,
  y: number,
  fontPx: number,
  shadowColor: string,
  shadowDx: number,
  shadowDy: number,
  gradStops: readonly [string, string, string],
): void {
  ctx.font = `800 ${fontPx}px ${SIGN_FONT_FAMILY}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = shadowColor;
  drawTrackedTitleText(ctx, displayText, startX + fontPx * shadowDx, y + fontPx * shadowDy, fontPx, 'fill');
  ctx.strokeStyle = '#240e04';
  ctx.lineWidth = Math.max(2, Math.round(fontPx * 0.045));
  drawTrackedTitleText(ctx, displayText, startX, y, fontPx, 'stroke');
  const grad = ctx.createLinearGradient(0, y - fontPx * 0.45, 0, y + fontPx * 0.45);
  grad.addColorStop(0, gradStops[0]);
  grad.addColorStop(0.68, gradStops[1]);
  grad.addColorStop(1, gradStops[2]);
  ctx.fillStyle = grad;
  drawTrackedTitleText(ctx, displayText, startX, y, fontPx, 'fill');
}

export function drawWoodPlaqueBackdrop(
  ctx: CanvasRenderingContext2D,
  tile: AtlasTileRect,
  outerPts: readonly PixelPoint[],
  innerTrimInsetPx: number,
): void {
  ctx.save();
  tracePixelContour(ctx, outerPts);
  ctx.clip();
  paintWalnutPlankFill(ctx, tile);
  strokeContour(ctx, outerPts, '#261005', 18);
  strokeContour(ctx, insetContourPixels(outerPts, 9), '#b97838', 3.5);
  const trimPts = insetContourPixels(outerPts, innerTrimInsetPx);
  strokeContour(ctx, trimPts, '#291206', 5.5);
  strokeContour(ctx, trimPts, '#e6be72', 2.8);
  ctx.restore();
  strokeContour(ctx, outerPts, '#1e0b03', 5);
}

export function drawFourPointSparkle(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  color: string,
): void {
  const inner = radius * 0.28;
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx, cy - radius);
  ctx.lineTo(cx + inner, cy - inner);
  ctx.lineTo(cx + radius, cy);
  ctx.lineTo(cx + inner, cy + inner);
  ctx.lineTo(cx, cy + radius);
  ctx.lineTo(cx - inner, cy + inner);
  ctx.lineTo(cx - radius, cy);
  ctx.lineTo(cx - inner, cy - inner);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export interface LoftedEndCapSpec {
  readonly x: number;
  readonly y: number;
  readonly u: number;
}

/** Sweeps a closed `ringCount`-vertex cross-section over `xSlices` segments with flat end caps & outward CCW winding. */
export function buildLoftedSnowProfileGeometry(
  xSlices: number,
  ringCount: number,
  sampleRingVertex: (
    i: number,
    j: number,
    outPos: [number, number, number],
    outUv: [number, number],
  ) => void,
  startCap: LoftedEndCapSpec,
  endCap: LoftedEndCapSpec,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const posScratch: [number, number, number] = [0, 0, 0];
  const uvScratch: [number, number] = [0, 0];

  for (let i = 0; i <= xSlices; i++) {
    for (let j = 0; j < ringCount; j++) {
      sampleRingVertex(i, j, posScratch, uvScratch);
      positions.push(posScratch[0], posScratch[1], posScratch[2]);
      uvs.push(uvScratch[0], uvScratch[1]);
    }
  }
  for (let i = 0; i < xSlices; i++) {
    const r0 = i * ringCount;
    const r1 = (i + 1) * ringCount;
    for (let j = 0; j < ringCount; j++) {
      const nj = (j + 1) % ringCount;
      indices.push(r0 + j, r1 + j, r0 + nj, r1 + j, r1 + nj, r0 + nj);
    }
  }

  const pushCap = (rowStart: number, cap: LoftedEndCapSpec, flip: boolean): void => {
    const ci = positions.length / 3;
    positions.push(cap.x, cap.y, 0);
    uvs.push(cap.u, 0.45);
    const rs = positions.length / 3;
    for (let j = 0; j < ringCount; j++) {
      const p = (rowStart + j) * 3;
      positions.push(positions[p]!, positions[p + 1]!, positions[p + 2]!);
      uvs.push(uvs[(rowStart + j) * 2]!, uvs[(rowStart + j) * 2 + 1]!);
    }
    for (let j = 0; j < ringCount; j++) {
      const nj = (j + 1) % ringCount;
      if (flip) {
        indices.push(ci, rs + nj, rs + j);
      } else {
        indices.push(ci, rs + j, rs + nj);
      }
    }
  };
  pushCap(0, startCap, false);
  pushCap(xSlices * ringCount, endCap, true);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}
