import * as THREE from 'three';
import { clamp, clampFinite, finiteOr } from '../../core/math';
import {
  MAX_SPEED_PATCHES,
  SPEED_PATCH_SAMPLE_COUNT,
  type ReadonlySimState,
  type SpeedPatchPoolView,
} from '../../sim/contracts';
import { markAttributeUploadRange, type GraphicsUtils } from './graphicsUtils';
import { createProceduralCanvasTexture } from './models/proceduralModelUtils';
import type { SharedLightingUniforms } from './toonMaterials';

const TEX_WIDTH = 512;
const TEX_HEIGHT = 1024;
const VERTS_PER_ROW = 3;
const ROWS_PER_LAYER = SPEED_PATCH_SAMPLE_COUNT;
const VERTS_PER_LAYER = ROWS_PER_LAYER * VERTS_PER_ROW;
const LAYERS_PER_PATCH = 2;
const VERTS_PER_PATCH = VERTS_PER_LAYER * LAYERS_PER_PATCH;
const QUADS_PER_LAYER = (ROWS_PER_LAYER - 1) * 2;
const INDICES_PER_LAYER = QUADS_PER_LAYER * 6;
const INDICES_PER_PATCH = INDICES_PER_LAYER * LAYERS_PER_PATCH;

const GROUND_NORMAL_OFFSET_M = 0.045;
const VEIL_NORMAL_OFFSET_M = 0.28;
const TIME_WRAP_PERIOD_SEC = 1024;
const SCROLL_PHASE_WRAP_TILES = 1024;

function drawSparkleStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
): void {
  ctx.beginPath();
  ctx.moveTo(cx, cy - outerR);
  ctx.lineTo(cx + innerR, cy - innerR);
  ctx.lineTo(cx + outerR, cy);
  ctx.lineTo(cx + innerR, cy + innerR);
  ctx.lineTo(cx, cy + outerR);
  ctx.lineTo(cx - innerR, cy + innerR);
  ctx.lineTo(cx - outerR, cy);
  ctx.lineTo(cx - innerR, cy - innerR);
  ctx.closePath();
}

function strokeCalligraphicRibbon(
  ctx: CanvasRenderingContext2D,
  pts: readonly { readonly x: number; readonly y: number; readonly w?: number }[],
  baseWidth: number,
  alphaScale = 1.0,
): void {
  if (pts.length < 2) return;

  const hasPerSegmentWidth = pts[0]!.w !== undefined;
  if (!hasPerSegmentWidth) {
    const trace = (): void => {
      ctx.beginPath();
      ctx.moveTo(pts[0]!.x, pts[0]!.y);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i]!.x, pts[i]!.y);
      }
    };

    // Pass 1: warm honey-amber halo & crisp amber contour (high contrast on white daylight snow)
    trace();
    ctx.strokeStyle = `rgba(217, 119, 6, ${(0.56 * alphaScale).toFixed(3)})`;
    ctx.lineWidth = baseWidth * 2.05;
    ctx.stroke();

    trace();
    ctx.strokeStyle = `rgba(204, 114, 10, ${(0.82 * alphaScale).toFixed(3)})`;
    ctx.lineWidth = baseWidth * 1.44;
    ctx.stroke();

    // Pass 2: luminous pale sun-gold body stroke
    trace();
    ctx.strokeStyle = `rgba(253, 230, 138, ${(0.95 * alphaScale).toFixed(3)})`;
    ctx.lineWidth = baseWidth * 0.96;
    ctx.stroke();

    // Pass 3: crisp frost-cream core highlight
    trace();
    ctx.strokeStyle = `rgba(255, 251, 235, ${(0.98 * alphaScale).toFixed(3)})`;
    ctx.lineWidth = Math.max(2.0, baseWidth * 0.48);
    ctx.stroke();
    return;
  }

  // Calligraphic tapered multi-pass stroke for curls/volutes
  const passes: ReadonlyArray<readonly [string, number]> = [
    [`rgba(217, 119, 6, ${(0.54 * alphaScale).toFixed(3)})`, 2.05],
    [`rgba(204, 114, 10, ${(0.82 * alphaScale).toFixed(3)})`, 1.44],
    [`rgba(253, 230, 138, ${(0.95 * alphaScale).toFixed(3)})`, 0.96],
    [`rgba(255, 251, 235, ${(0.98 * alphaScale).toFixed(3)})`, 0.48],
  ];

  for (let p = 0; p < passes.length; p++) {
    const [style, mult] = passes[p]!;
    ctx.strokeStyle = style;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const segW = ((a.w ?? 1) + (b.w ?? 1)) * 0.5 * baseWidth * mult;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineWidth = Math.max(1.4, segW);
      ctx.stroke();
    }
  }
}

function drawFolkScrollFlourish(
  ctx: CanvasRenderingContext2D,
  anchorX: number,
  anchorY: number,
  side: -1 | 1,
  radiusX: number,
  radiusY: number,
  strokeW: number,
): void {
  const steps = 32;
  const pts: Array<{ x: number; y: number; w: number }> = [];
  // Sweeps boldly downhill & outward from the main ribbon, then curls 1.25 turns into an airy volute
  const curlCenterX = anchorX + side * (radiusX * 1.08);
  const curlCenterY = anchorY + radiusY * 0.72;

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    if (t < 0.30) {
      const u = t / 0.30;
      const ease = u * u * (3 - 2 * u);
      const sx = anchorX + side * radiusX * 0.32 * ease;
      const sy = anchorY - radiusY * 0.55 * (1 - u) + radiusY * 0.16 * u;
      pts.push({ x: sx, y: sy, w: 0.65 + 0.42 * u });
    } else {
      const u = (t - 0.30) / 0.70;
      const startAngle = side > 0 ? Math.PI * 1.06 : -Math.PI * 0.06;
      const sweep = side > 0 ? Math.PI * 2.25 : -Math.PI * 2.25;
      const ang = startAngle + sweep * u;
      const taper = 1.0 - 0.72 * Math.pow(u, 0.85);
      pts.push({
        x: curlCenterX + Math.cos(ang) * radiusX * taper,
        y: curlCenterY + Math.sin(ang) * radiusY * taper,
        w: 1.06 - 0.68 * u,
      });
    }
  }
  strokeCalligraphicRibbon(ctx, pts, strokeW, 0.96);

  // Clean bold Scandinavian rosemaling teardrop wind-leaves fanning off the outer curve
  const leafSpecs: ReadonlyArray<readonly [number, number, number, number]> = [
    [0.86, -0.58, 0.54, -0.45],
    [0.98, 0.02, 0.62, 0.08],
    [0.78, 0.56, 0.48, 0.56],
  ];

  for (let k = 0; k < leafSpecs.length; k++) {
    const [oxMult, oyMult, lenMult, rotOff] = leafSpecs[k]!;
    const lx = curlCenterX + side * radiusX * oxMult;
    const ly = curlCenterY + radiusY * oyMult;
    const len = radiusX * lenMult;
    const wid = len * 0.34;
    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(side * (0.48 + rotOff));
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(len * 0.40, -wid, len, 0);
    ctx.quadraticCurveTo(len * 0.40, wid, 0, 0);
    ctx.closePath();
    ctx.strokeStyle = 'rgba(204, 114, 10, 0.86)';
    ctx.lineWidth = 4.2;
    ctx.stroke();
    ctx.fillStyle = 'rgba(253, 230, 138, 0.94)';
    ctx.fill();

    // Inner cream teardrop vein
    ctx.beginPath();
    ctx.moveTo(len * 0.16, 0);
    ctx.quadraticCurveTo(len * 0.48, -wid * 0.22, len * 0.82, 0);
    ctx.strokeStyle = 'rgba(255, 251, 235, 0.96)';
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * Hand-paints a seamlessly vertically tileable (`512x1024`) Scandinavian folk wind-swirl
 * ribbon texture matching the storybook concept art: soft warm honey-amber under-wash &
 * delicate amber contours (`#d97706` / `#e8a328`) beneath luminous pale sun-gold (`#fde68a`)
 * and frost-cream (`#fffbeb`) flowing parallel streamlines, bold rosemaling curls, teardrop
 * leaf flourishes, and 4-point wind sparkles.
 * Pure Canvas2D (`flipY = false` convention: `+y` flows downhill).
 */
export function drawTailwindRibbonTexture(
  ctx: CanvasRenderingContext2D,
  width = TEX_WIDTH,
  height = TEX_HEIGHT,
): void {
  ctx.save();
  ctx.clearRect(0, 0, width, height);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // 1. Soft sunlit honey-amber brushed under-wash extending cleanly toward active lane edges
  const washGrad = ctx.createLinearGradient(0, 0, width, 0);
  washGrad.addColorStop(0.0, 'rgba(232, 163, 40, 0.0)');
  washGrad.addColorStop(0.04, 'rgba(232, 163, 40, 0.13)');
  washGrad.addColorStop(0.14, 'rgba(232, 163, 40, 0.22)');
  washGrad.addColorStop(0.34, 'rgba(217, 119, 6, 0.28)');
  washGrad.addColorStop(0.5, 'rgba(245, 194, 72, 0.36)');
  washGrad.addColorStop(0.66, 'rgba(217, 119, 6, 0.28)');
  washGrad.addColorStop(0.86, 'rgba(232, 163, 40, 0.22)');
  washGrad.addColorStop(0.96, 'rgba(232, 163, 40, 0.13)');
  washGrad.addColorStop(1.0, 'rgba(232, 163, 40, 0.0)');
  ctx.fillStyle = washGrad;
  ctx.fillRect(0, 0, width, height);

  const buildPeriodicStream = (
    xFn: (phaseRad: number) => number,
    segments = 96,
  ): Array<{ x: number; y: number }> => {
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = -4; i <= segments + 4; i++) {
      const y = (i / segments) * height;
      const phase = (y / height) * Math.PI * 2;
      pts.push({ x: xFn(phase), y });
    }
    return pts;
  };

  // Soft luminous cream-gold air corridor following the central S-curve
  const centerXAtPhase = (p: number): number => width * (0.5 + 0.12 * Math.sin(p));
  const glowBandPts = buildPeriodicStream(centerXAtPhase);
  ctx.beginPath();
  ctx.moveTo(glowBandPts[0]!.x, glowBandPts[0]!.y);
  for (let i = 1; i < glowBandPts.length; i++) {
    ctx.lineTo(glowBandPts[i]!.x, glowBandPts[i]!.y);
  }
  ctx.strokeStyle = 'rgba(253, 230, 138, 0.28)';
  ctx.lineWidth = width * 0.28;
  ctx.stroke();

  // 2. Clean non-crossing parallel wind-stream guide ribbons (zero spaghetti tangling!)
  const leftGuidePts = buildPeriodicStream(
    (p) => centerXAtPhase(p) - width * (0.145 + 0.025 * Math.cos(p)),
  );
  const rightGuidePts = buildPeriodicStream(
    (p) => centerXAtPhase(p) + width * (0.145 - 0.025 * Math.cos(p)),
  );
  const outerLeftWhisper = buildPeriodicStream(
    (p) => centerXAtPhase(p) - width * (0.255 + 0.02 * Math.sin(p * 2)),
  );
  const outerRightWhisper = buildPeriodicStream(
    (p) => centerXAtPhase(p) + width * (0.255 - 0.02 * Math.sin(p * 2)),
  );

  // Subtle warm amber-gold woven outer edge threads framing the active lane boundaries (~0.08 / ~0.92)
  const leftEdgeThread = buildPeriodicStream(
    (p) => width * (0.08 + 0.012 * Math.sin(p * 2)),
  );
  const rightEdgeThread = buildPeriodicStream(
    (p) => width * (0.92 - 0.012 * Math.sin(p * 2)),
  );
  const leftEdgeCounter = buildPeriodicStream(
    (p) => width * (0.08 - 0.008 * Math.cos(p * 2)),
  );
  const rightEdgeCounter = buildPeriodicStream(
    (p) => width * (0.92 + 0.008 * Math.cos(p * 2)),
  );

  strokeCalligraphicRibbon(ctx, leftEdgeCounter, width * 0.007, 0.52);
  strokeCalligraphicRibbon(ctx, rightEdgeCounter, width * 0.007, 0.52);
  strokeCalligraphicRibbon(ctx, leftEdgeThread, width * 0.012, 0.78);
  strokeCalligraphicRibbon(ctx, rightEdgeThread, width * 0.012, 0.78);
  strokeCalligraphicRibbon(ctx, outerLeftWhisper, width * 0.011, 0.62);
  strokeCalligraphicRibbon(ctx, outerRightWhisper, width * 0.011, 0.62);
  strokeCalligraphicRibbon(ctx, leftGuidePts, width * 0.017, 0.86);
  strokeCalligraphicRibbon(ctx, rightGuidePts, width * 0.017, 0.86);
  strokeCalligraphicRibbon(ctx, glowBandPts, width * 0.028, 1.0);

  // 3. Four bold, airy Scandinavian folk wind-scrolls & rosemaling teardrop flourishes (wrapped seamlessly)
  const scrollSpecs: ReadonlyArray<{
    readonly yFrac: number;
    readonly side: -1 | 1;
    readonly rxFrac: number;
    readonly ryFrac: number;
    readonly widthFrac: number;
  }> = [
    { yFrac: 0.125, side: 1, rxFrac: 0.145, ryFrac: 0.088, widthFrac: 0.022 },
    { yFrac: 0.375, side: -1, rxFrac: 0.150, ryFrac: 0.092, widthFrac: 0.023 },
    { yFrac: 0.625, side: 1, rxFrac: 0.142, ryFrac: 0.086, widthFrac: 0.022 },
    { yFrac: 0.875, side: -1, rxFrac: 0.148, ryFrac: 0.090, widthFrac: 0.023 },
  ];

  for (let i = 0; i < scrollSpecs.length; i++) {
    const spec = scrollSpecs[i]!;
    const baseY = spec.yFrac * height;
    const phase = spec.yFrac * Math.PI * 2;
    const anchorX = centerXAtPhase(phase);
    const rx = width * spec.rxFrac;
    const ry = height * spec.ryFrac;
    const strokeW = width * spec.widthFrac;

    for (let wrap = -1; wrap <= 1; wrap++) {
      const wy = baseY + wrap * height;
      if (wy < -ry * 2.5 || wy > height + ry * 2.5) continue;
      drawFolkScrollFlourish(ctx, anchorX, wy, spec.side, rx, ry, strokeW);
    }
  }

  // 4. Crisp 4-point storybook sparkles & drifting golden breeze motes (wrapped seamlessly)
  const sparkleSpecs: ReadonlyArray<readonly [number, number, number]> = [
    [0.19, 0.06, 13],
    [0.82, 0.17, 15],
    [0.24, 0.28, 11],
    [0.77, 0.42, 14],
    [0.18, 0.54, 15],
    [0.83, 0.68, 12],
    [0.25, 0.79, 14],
    [0.76, 0.92, 13],
    [0.50, 0.24, 10],
    [0.48, 0.74, 10],
  ];

  for (let i = 0; i < sparkleSpecs.length; i++) {
    const [xFrac, yFrac, rPx] = sparkleSpecs[i]!;
    const sx = xFrac * width;
    const baseY = yFrac * height;
    const outerR = (rPx / TEX_WIDTH) * width;
    const innerR = outerR * 0.26;

    for (let wrap = -1; wrap <= 1; wrap++) {
      const sy = baseY + wrap * height;
      if (sy < -outerR * 2 || sy > height + outerR * 2) continue;

      drawSparkleStar(ctx, sx, sy, outerR * 1.24, innerR * 1.24);
      ctx.fillStyle = 'rgba(204, 114, 10, 0.72)';
      ctx.fill();

      drawSparkleStar(ctx, sx, sy, outerR, innerR);
      ctx.fillStyle = 'rgba(255, 251, 235, 0.99)';
      ctx.fill();
    }
  }

  // Delicate floating cream-gold dust motes
  for (let i = 0; i < 20; i++) {
    const xFrac = 0.14 + 0.72 * (((i * 0.381966) % 1 + 1) % 1);
    const yFrac = ((i * 0.618034 + 0.09) % 1 + 1) % 1;
    const dotR = (2.6 + (i % 3) * 1.0) * (width / TEX_WIDTH);
    const dx = xFrac * width;
    const dy = yFrac * height;
    ctx.beginPath();
    ctx.arc(dx, dy, dotR * 1.55, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(217, 119, 6, 0.48)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(dx, dy, dotR, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 251, 235, 0.95)';
    ctx.fill();
  }

  ctx.restore();
}

/**
 * Single-draw-call terrain-draped Mountain Tailwind Ribbon renderer (folk wind-swirl
 * speed patches). Packs both the ground-draped layer (`+0.045 m` along normal, 3x16
 * ground-hugged filigree) and floating translucent golden breeze veil (`+0.28 m` along
 * normal with sinusoidal wind undulation and drifting sparkles) for up to
 * `MAX_SPEED_PATCHES` ribbons into ONE preallocated `BufferGeometry`. Rebuilds vertex
 * buffers only when `patches.version` or `rebaseCount` changes; zero hot-loop allocations.
 */
export class SpeedPatchRibbons {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  readonly texture: THREE.Texture;

  private readonly maxPatches: number;
  private readonly positions: Float32Array;
  private readonly normals: Float32Array;
  private readonly uvs: Float32Array;
  private readonly ribbonData: Float32Array;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly normalAttr: THREE.BufferAttribute;
  private readonly uvAttr: THREE.BufferAttribute;
  private readonly ribbonDataAttr: THREE.BufferAttribute;
  private readonly geometry: THREE.BufferGeometry;

  private readonly uTime = { value: 0 };
  private readonly uScrollPhase = { value: 0 };
  private readonly uBoostIntensity = { value: 0 };

  private lastPatchVersion = -1;
  private lastRebaseCount = -1;
  private lastWorldGeneration = -1;
  private animTimeSec = 0;
  private scrollPhase = 0;

  constructor(
    gfx: GraphicsUtils,
    sharedUniforms?: SharedLightingUniforms,
    maxPatches = MAX_SPEED_PATCHES,
  ) {
    this.maxPatches = Math.max(1, maxPatches);
    const maxVerts = this.maxPatches * VERTS_PER_PATCH;
    const maxIndices = this.maxPatches * INDICES_PER_PATCH;

    this.positions = new Float32Array(maxVerts * 3);
    this.normals = new Float32Array(maxVerts * 3);
    this.uvs = new Float32Array(maxVerts * 2);
    this.ribbonData = new Float32Array(maxVerts * 3);

    const indices =
      maxVerts <= 65535 ? new Uint16Array(maxIndices) : new Uint32Array(maxIndices);
    let iPtr = 0;
    for (let p = 0; p < this.maxPatches; p++) {
      for (let layer = 0; layer < LAYERS_PER_PATCH; layer++) {
        const layerVertBase = p * VERTS_PER_PATCH + layer * VERTS_PER_LAYER;
        for (let r = 0; r < ROWS_PER_LAYER - 1; r++) {
          const r0 = layerVertBase + r * VERTS_PER_ROW;
          const r1 = r0 + VERTS_PER_ROW;
          // Left-to-center quad
          indices[iPtr++] = r0;
          indices[iPtr++] = r0 + 1;
          indices[iPtr++] = r1 + 1;
          indices[iPtr++] = r0;
          indices[iPtr++] = r1 + 1;
          indices[iPtr++] = r1;
          // Center-to-right quad
          indices[iPtr++] = r0 + 1;
          indices[iPtr++] = r0 + 2;
          indices[iPtr++] = r1 + 2;
          indices[iPtr++] = r0 + 1;
          indices[iPtr++] = r1 + 2;
          indices[iPtr++] = r1 + 1;
        }
      }
    }

    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.normalAttr = new THREE.BufferAttribute(this.normals, 3);
    this.normalAttr.setUsage(THREE.DynamicDrawUsage);
    this.uvAttr = new THREE.BufferAttribute(this.uvs, 2);
    this.uvAttr.setUsage(THREE.DynamicDrawUsage);
    this.ribbonDataAttr = new THREE.BufferAttribute(this.ribbonData, 3);
    this.ribbonDataAttr.setUsage(THREE.DynamicDrawUsage);

    this.geometry = new THREE.BufferGeometry();
    this.geometry.name = 'SpeedPatchRibbonsGeo';
    this.geometry.setAttribute('position', this.posAttr);
    this.geometry.setAttribute('normal', this.normalAttr);
    this.geometry.setAttribute('uv', this.uvAttr);
    this.geometry.setAttribute('aRibbonData', this.ribbonDataAttr);
    this.geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    this.geometry.setDrawRange(0, 0);
    gfx.markAsCache(this.geometry, 'SpeedPatchRibbonsGeo');

    this.texture = createProceduralCanvasTexture(
      gfx,
      TEX_WIDTH,
      TEX_HEIGHT,
      (ctx) => drawTailwindRibbonTexture(ctx, TEX_WIDTH, TEX_HEIGHT),
      'SpeedPatchRibbonTex',
      [253, 230, 138, 224],
      4,
    );
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.RepeatWrapping;
    this.texture.flipY = false;
    this.texture.anisotropy = 8;
    this.texture.needsUpdate = true;

    const material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: this.texture,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
      fog: true,
    });
    material.name = 'SpeedPatchRibbonsMat';

    const uNightProgress = sharedUniforms?.uNightProgress ?? { value: 0 };
    const uBlizzardDim = sharedUniforms?.uBlizzardDim ?? { value: 0 };

    material.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.uTime;
      shader.uniforms.uScrollPhase = this.uScrollPhase;
      shader.uniforms.uBoostIntensity = this.uBoostIntensity;
      shader.uniforms.uNightProgress = uNightProgress;
      shader.uniforms.uBlizzardDim = uBlizzardDim;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
attribute vec3 aRibbonData;
uniform float uTime;
varying vec2 vRibbonUv;
varying vec3 vRibbonData;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
float rEndEnv = sin(clamp(aRibbonData.x, 0.0, 1.0) * 3.14159265);
float rVeilWave = aRibbonData.y * rEndEnv * (0.06 * sin(aRibbonData.x * 12.56637 - uTime * 3.6 + aRibbonData.z));
transformed += normal * rVeilWave;
vRibbonUv = uv;
vRibbonData = aRibbonData;`,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uTime;
uniform float uScrollPhase;
uniform float uBoostIntensity;
uniform float uNightProgress;
uniform float uBlizzardDim;
varying vec2 vRibbonUv;
varying vec3 vRibbonData;

float tailwindSparkleHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}`,
        )
        .replace(
          '#include <map_fragment>',
          `float rProg = clamp(vRibbonData.x, 0.0, 1.0);
float rLayer = clamp(vRibbonData.y, 0.0, 1.0);
float rPhase = vRibbonData.z;
float rBoost = clamp(uBoostIntensity, 0.0, 1.0);

float groundV = vRibbonUv.y - uScrollPhase + rPhase * 0.15915494;
vec4 sampledRibbon = texture2D(map, vec2(vRibbonUv.x, groundV));

// Crisp physical-boundary alignment with feathered outer edges & tips
float endFade = smoothstep(0.0, 0.055, rProg) * smoothstep(1.0, 0.92, rProg);
float across = vRibbonUv.x * 2.0 - 1.0;
float absAcross = abs(across);
float edgeFade = 1.0 - smoothstep(0.88, 1.0, absAcross);
float shapeMask = endFade * edgeFade;

// Animated procedural 4-point wind sparkles drifting downhill (wrap-safe integer cell multipliers)
float sparkV = vRibbonUv.y - uScrollPhase * mix(1.25, 1.5, rLayer);
vec2 sparkGrid = vec2(vRibbonUv.x * 5.5, sparkV * 4.0 + rPhase);
vec2 sparkCell = floor(sparkGrid);
vec2 sparkLocal = fract(sparkGrid) - 0.5;
float h = tailwindSparkleHash(sparkCell);
vec2 sparkOff = (vec2(fract(h * 17.3), fract(h * 31.7)) - 0.5) * 0.42;
vec2 sp = (sparkLocal - sparkOff) * 2.6;
float starRay = exp(-abs(sp.y) * 9.0) * clamp(1.0 - abs(sp.x), 0.0, 1.0)
              + exp(-abs(sp.x) * 9.0) * clamp(1.0 - abs(sp.y), 0.0, 1.0);
float starCore = exp(-dot(sp, sp) * 13.0);
float twinkle = 0.45 + 0.55 * sin(uTime * 5.4 + h * 42.0 + rPhase);
float sparkMask = step(0.58, h) * twinkle * clamp(starCore + starRay * 0.78, 0.0, 1.0);
float sparkBoost = sparkMask * (1.0 + 0.45 * rBoost);

// Layer 1 (floating breeze veil): pure silky wind-sheen wisps + floating sparkles so Layer 0's
// crisp Scandinavian filigree is never muddied by a double-printed copy!
float veilFlow = vRibbonUv.y * 6.2831853 - uScrollPhase * 6.2831853 + rPhase;
float wisp1 = exp(-pow((across - 0.34 * sin(veilFlow * 0.5)) * 4.8, 2.0));
float wisp2 = exp(-pow((across + 0.42 * cos(veilFlow * 0.5 + 1.1)) * 5.5, 2.0)) * 0.75;
float veilSheen = clamp((0.26 * exp(-absAcross * absAcross * 3.2) + wisp1 * 0.44 + wisp2 * 0.32), 0.0, 0.72);

// Storybook carved-gold entry threshold wind-chevron arc on Layer 0 near rProg in [0.02, 0.13]
float entryCurve = 0.048 + 0.048 * (1.0 - absAcross * absAcross);
float entryDelta = rProg - entryCurve;
float entryWindow = (1.0 - rLayer) * smoothstep(0.015, 0.03, rProg) * (1.0 - smoothstep(0.12, 0.145, rProg));
float entryCore = exp(-pow(entryDelta * 44.0, 2.0)) * entryWindow;
float entryHalo = exp(-pow(entryDelta * 19.0, 2.0)) * entryWindow;

// Daylight vs dusk/midnight palette adaptation (linear RGB; MeshBasicMaterial encodes to sRGB):
// Warm sunlit honey-amber contour depth in bright daylight (uNightProgress == 0) for white-snow contrast;
// luminous sun-gold (#fde68a) & frost-cream (#fffbeb) glow at twilight/midnight (uNightProgress >= 0.4).
float nightMix = smoothstep(0.06, 0.48, uNightProgress);
float lum = dot(sampledRibbon.rgb, vec3(0.2126, 0.7152, 0.0722));
vec3 dayWarmAmber = vec3(0.64, 0.16, 0.002);
vec3 daySunGold = vec3(0.95, 0.62, 0.07);
vec3 dayCream = vec3(1.0, 0.94, 0.70);
vec3 dayCol = mix(dayWarmAmber, daySunGold, smoothstep(0.25, 0.70, lum));
dayCol = mix(dayCol, dayCream, smoothstep(0.75, 0.95, lum));

vec3 duskWarmGold = vec3(0.90, 0.52, 0.08);
vec3 duskSunGold = vec3(0.982, 0.791, 0.254);
vec3 duskCream = vec3(1.0, 0.975, 0.87);
vec3 duskCol = mix(duskWarmGold, duskSunGold, smoothstep(0.20, 0.58, lum));
duskCol = mix(duskCol, duskCream, smoothstep(0.64, 0.93, lum));

vec3 groundCol = mix(dayCol, duskCol, nightMix);
vec3 entryHaloCol = mix(dayWarmAmber, duskWarmGold, nightMix);
vec3 entryCoreCol = mix(dayCream, duskCream, nightMix);
groundCol = mix(groundCol, entryHaloCol, clamp(entryHalo * 0.85, 0.0, 1.0));
groundCol = mix(groundCol, entryCoreCol, clamp(entryCore * 0.96, 0.0, 1.0));

vec3 veilCol = mix(mix(daySunGold, dayCream, 0.45 + 0.45 * wisp1), mix(duskSunGold, duskCream, 0.55 + 0.45 * wisp1), nightMix);

vec3 ribbonCol = mix(groundCol, veilCol, rLayer);
ribbonCol = mix(ribbonCol, duskCream, clamp(sparkBoost * 0.92, 0.0, 1.0));
ribbonCol *= (1.0 + 0.28 * rBoost) * (1.0 - uBlizzardDim * 0.15);

float groundAlpha = max(
  sampledRibbon.a * mix(0.96, 0.92, nightMix),
  clamp(entryHalo * 0.78 + entryCore * 0.96, 0.0, 0.96)
) + sparkBoost * 0.36;
float veilAlpha = veilSheen * mix(0.42, 0.50, nightMix) + sparkBoost * 0.76;
float finalAlpha = clamp(mix(groundAlpha, veilAlpha, rLayer) * shapeMask, 0.0, 0.96);

diffuseColor.rgb = ribbonCol;
diffuseColor.a = finalAlpha;`,
        );
    };
    material.customProgramCacheKey = () => 'speed-patch-tailwind-ribbon-v3';
    gfx.markAsCache(material, 'SpeedPatchRibbonsMat');

    this.mesh = gfx.createMesh(this.geometry, material, 'SpeedPatchRibbonsMesh');
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.renderOrder = 1;
    this.mesh.visible = false;
    gfx.markAsCache(this.mesh, 'SpeedPatchRibbonsMesh');
  }

  get currentScrollPhase(): number {
    return this.scrollPhase;
  }

  reset(): void {
    this.lastPatchVersion = -1;
    this.lastRebaseCount = -1;
    this.lastWorldGeneration = -1;
    this.animTimeSec = 0;
    this.scrollPhase = 0;
    this.uTime.value = 0;
    this.uScrollPhase.value = 0;
    this.uBoostIntensity.value = 0;
    this.geometry.setDrawRange(0, 0);
    this.mesh.visible = false;
  }

  sync(simState: ReadonlySimState, dtSec: number): void {
    const boost = clamp(finiteOr(simState.speedBoostIntensity, 0), 0, 1);
    this.uBoostIntensity.value = boost;
    if (!simState.paused) {
      const dt = clampFinite(dtSec, 0, 0.25, 0);
      this.animTimeSec = (this.animTimeSec + dt) % TIME_WRAP_PERIOD_SEC;
      this.uTime.value = this.animTimeSec;
      const scrollRate = 0.36 + (0.82 - 0.36) * boost;
      this.scrollPhase = (this.scrollPhase + dt * scrollRate) % SCROLL_PHASE_WRAP_TILES;
      this.uScrollPhase.value = this.scrollPhase;
    }

    const patches = simState.entities.speedPatches;
    const needsRebuild =
      patches.version !== this.lastPatchVersion ||
      simState.rebase.rebaseCount !== this.lastRebaseCount ||
      simState.worldGeneration !== this.lastWorldGeneration;

    if (!needsRebuild) return;

    this.lastPatchVersion = patches.version;
    this.lastRebaseCount = simState.rebase.rebaseCount;
    this.lastWorldGeneration = simState.worldGeneration;

    this.rebuildGeometry(patches);
  }

  private rebuildGeometry(patches: SpeedPatchPoolView): void {
    const activeCount = Math.min(patches.count, this.maxPatches);
    const S = patches.sampleCount;
    if (activeCount <= 0 || S < ROWS_PER_LAYER) {
      this.geometry.setDrawRange(0, 0);
      this.mesh.visible = false;
      return;
    }

    const pos = this.positions;
    const norm = this.normals;
    const uv = this.uvs;
    const data = this.ribbonData;
    const invRows = 1 / (ROWS_PER_LAYER - 1);

    for (let p = 0; p < activeCount; p++) {
      const sampleBase = p * S;
      const hw = Math.max(0.5, patches.halfWidth[p]!);
      // Elongated vertical repeat (~11-12.5 m per 1024 px tile) counters low-angle chase-camera
      // foreshortening so Scandinavian curls & leaf flourishes stay open, bold, and legible.
      const invTileLen = 1 / Math.max(9.0, hw * 6.0);
      const segId = patches.segmentIds[p]!;
      const lenHash = Math.round(patches.length[p]! * 100);
      const hwHash = Math.round(hw * 100);
      const kindHash = patches.kind[p]!;
      const phaseSeed =
        (((segId * 1.6180339 + lenHash * 0.0371 + hwHash * 0.1137 + kindHash * 1.91) % 6.2831853) +
          6.2831853) %
        6.2831853;

      for (let layer = 0; layer < LAYERS_PER_PATCH; layer++) {
        const layerVertBase = p * VERTS_PER_PATCH + layer * VERTS_PER_LAYER;
        let cumDist = 0;
        let prevCx = patches.centerX[sampleBase]!;
        let prevCy = patches.centerY[sampleBase]!;
        let prevCz = patches.centerZ[sampleBase]!;

        for (let r = 0; r < ROWS_PER_LAYER; r++) {
          const sIdx = sampleBase + r;
          const cx = patches.centerX[sIdx]!;
          const cy = patches.centerY[sIdx]!;
          const cz = patches.centerZ[sIdx]!;
          if (r > 0) {
            cumDist += Math.hypot(cx - prevCx, cy - prevCy, cz - prevCz);
          }
          prevCx = cx;
          prevCy = cy;
          prevCz = cz;

          const lx = patches.leftX[sIdx]!;
          const ly = patches.leftY[sIdx]!;
          const lz = patches.leftZ[sIdx]!;
          const rx = patches.rightX[sIdx]!;
          const ry = patches.rightY[sIdx]!;
          const rz = patches.rightZ[sIdx]!;
          const nx = patches.normalX[sIdx]!;
          const ny = patches.normalY[sIdx]!;
          const nz = patches.normalZ[sIdx]!;

          const u = r * invRows;
          const tipEnv = Math.sin(u * Math.PI);
          const envPow = Math.pow(Math.max(0, tipEnv), 0.22);
          const widthScale = layer === 0 ? 0.82 + 0.18 * envPow : 0.86 + 0.14 * envPow;

          // Subtle organic tip pinch at both ends matching concept silhouette
          const tlx = cx + (lx - cx) * widthScale;
          const tly = cy + (ly - cy) * widthScale;
          const tlz = cz + (lz - cz) * widthScale;
          const trx = cx + (rx - cx) * widthScale;
          const tryY = cy + (ry - cy) * widthScale;
          const trz = cz + (rz - cz) * widthScale;

          const centerLift =
            layer === 0
              ? GROUND_NORMAL_OFFSET_M
              : VEIL_NORMAL_OFFSET_M * (0.35 + 0.65 * Math.pow(Math.max(0, tipEnv), 0.45));
          const edgeLift = layer === 0 ? GROUND_NORMAL_OFFSET_M : centerLift * 0.78;
          const vCoord = cumDist * invTileLen;

          const rowVertBase = layerVertBase + r * VERTS_PER_ROW;
          const p0 = rowVertBase * 3;
          // Left vertex
          pos[p0] = tlx + nx * edgeLift;
          pos[p0 + 1] = tly + ny * edgeLift;
          pos[p0 + 2] = tlz + nz * edgeLift;
          // Center vertex
          pos[p0 + 3] = cx + nx * centerLift;
          pos[p0 + 4] = cy + ny * centerLift;
          pos[p0 + 5] = cz + nz * centerLift;
          // Right vertex
          pos[p0 + 6] = trx + nx * edgeLift;
          pos[p0 + 7] = tryY + ny * edgeLift;
          pos[p0 + 8] = trz + nz * edgeLift;

          for (let c = 0; c < 3; c++) {
            const nIdx = p0 + c * 3;
            norm[nIdx] = nx;
            norm[nIdx + 1] = ny;
            norm[nIdx + 2] = nz;

            data[nIdx] = u;
            data[nIdx + 1] = layer;
            data[nIdx + 2] = phaseSeed;
          }

          const uv0 = rowVertBase * 2;
          uv[uv0] = 0;
          uv[uv0 + 1] = vCoord;
          uv[uv0 + 2] = 0.5;
          uv[uv0 + 3] = vCoord;
          uv[uv0 + 4] = 1;
          uv[uv0 + 5] = vCoord;
        }
      }
    }

    const totalVerts = activeCount * VERTS_PER_PATCH;
    markAttributeUploadRange(this.posAttr, 0, totalVerts * 3);
    markAttributeUploadRange(this.normalAttr, 0, totalVerts * 3);
    markAttributeUploadRange(this.uvAttr, 0, totalVerts * 2);
    markAttributeUploadRange(this.ribbonDataAttr, 0, totalVerts * 3);
    this.geometry.setDrawRange(0, activeCount * INDICES_PER_PATCH);
    this.mesh.visible = true;
  }
}
