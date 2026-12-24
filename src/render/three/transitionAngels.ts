/// <reference types="vite/client" />
/// <reference path="../../vite-env.d.ts" />
import * as THREE from 'three';
import { clamp, clampFinite, lerp, lerpAngle, smootherstep } from '../../core/math';
import type { ReadonlySimState } from '../../sim/contracts';
import angelSpritesUrl from './assets/angelSprites.png?w=512&h=384&cols=4&rows=3&dilate=4&format=webp';
import { markAttributeUploadRange, type GraphicsUtils } from './graphicsUtils';
import { decodeImageForAtlasDraw, uploadCanvasToFlippedDataTexture } from './spriteAtlas';
import type { SharedLightingUniforms } from './toonMaterials';

export const ANGEL_SPRITE_COLS = 4;
export const ANGEL_SPRITE_ROWS = 3;
export const ANGEL_SPRITE_FRAME_COUNT = 12;
export const ANGEL_ATLAS_WIDTH = 1024;
export const ANGEL_ATLAS_HEIGHT = 768;

const ANGEL_RUNTIME_WIDTH = 512;
const ANGEL_RUNTIME_HEIGHT = 384;

const ANGEL_SPRITE_SIZE_M = 2.65;
const MAX_ANGEL_FX_PARTICLES = 64;
const FX_TEX_SIZE = 32;
const RING_RADIUS_M = 0.95;

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _tiltQuat = new THREE.Quaternion();
const _fwdAxis = new THREE.Vector3(0, 0, 1);
const _scale = new THREE.Vector3();
const _color = new THREE.Color();
const _upAxis = new THREE.Vector3(0, 1, 0);
const _beamStart = new THREE.Vector3();
const _beamEnd = new THREE.Vector3();
const _beamMid = new THREE.Vector3();
const _beamDir = new THREE.Vector3();
const _ringLeft = new THREE.Vector3();
const _ringRight = new THREE.Vector3();

const RING_AURA_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const RING_AURA_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform float uOpacity;
uniform float uExpand;

varying vec2 vUv;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float ang = r > 1e-4 ? atan(p.y, p.x) : 0.0;

  float ringCenter = clamp(0.66 + uExpand * 0.14, 0.5, 0.84);
  float d = abs(r - ringCenter);
  float coreBand = exp(-(d * d) / 0.0042);
  float auraBand = exp(-(d * d) / 0.022) * 0.58;
  float shimmer = 0.82 + 0.18 * sin(ang * 8.0 - uTime * 3.8);
  float outerFade = 1.0 - smoothstep(0.86, 0.995, r);

  float glow = (coreBand + auraBand * shimmer) * outerFade;
  vec3 amberCol = vec3(0.96, 0.70, 0.20);
  vec3 goldCol = vec3(1.0, 0.89, 0.47);
  vec3 creamCol = vec3(1.0, 0.99, 0.90);

  vec3 col = mix(amberCol, goldCol, clamp(auraBand * 1.15 + coreBand * 0.5, 0.0, 1.0));
  col = mix(col, creamCol, clamp(coreBand * 0.92, 0.0, 1.0));

  float alpha = clamp(glow * uOpacity, 0.0, 1.0);
  if (alpha <= 0.002) discard;
  gl_FragColor = vec4(col, alpha);
}
`;

/**
 * Computes the sub-rect UV transform `(uOffset, vOffset, uScale, vScale)` for a frame
 * in the 4×3 (12-frame) `angelSprites.png` sheet (`flipY = false`, vertically flipped
 * DataTexture rows), inset by 2 texels to prevent cross-cell bleed across mip levels.
 * Setting `flipX = true` mirrors horizontally via negative `uScale`.
 */
export function computeAngelFrameUvRect(
  frameIndex: number,
  flipX: boolean,
  out: THREE.Vector4,
): THREE.Vector4 {
  const idx =
    ((Math.floor(frameIndex) % ANGEL_SPRITE_FRAME_COUNT) + ANGEL_SPRITE_FRAME_COUNT) %
    ANGEL_SPRITE_FRAME_COUNT;
  const col = idx % ANGEL_SPRITE_COLS;
  const row = Math.floor(idx / ANGEL_SPRITE_COLS);
  const padU = 2 / ANGEL_ATLAS_WIDTH;
  const padV = 2 / ANGEL_ATLAS_HEIGHT;
  const u0 = col / ANGEL_SPRITE_COLS + padU;
  const u1 = (col + 1) / ANGEL_SPRITE_COLS - padU;
  const v0 = 1 - (row + 1) / ANGEL_SPRITE_ROWS + padV;
  const v1 = 1 - row / ANGEL_SPRITE_ROWS - padV;
  const du = u1 - u0;
  const dv = v1 - v0;
  if (flipX) {
    out.set(u1, v0, -du, dv);
  } else {
    out.set(u0, v0, du, dv);
  }
  return out;
}

function drawAngelFallbackCells(
  ctx: CanvasRenderingContext2D,
  width = ANGEL_RUNTIME_WIDTH,
  height = ANGEL_RUNTIME_HEIGHT,
): void {
  const cellW = width / ANGEL_SPRITE_COLS;
  const cellH = height / ANGEL_SPRITE_ROWS;
  ctx.clearRect(0, 0, width, height);
  for (let r = 0; r < ANGEL_SPRITE_ROWS; r++) {
    for (let c = 0; c < ANGEL_SPRITE_COLS; c++) {
      const cx = c * cellW + cellW * 0.5;
      const cy = r * cellH + cellH * 0.52;
      ctx.save();
      ctx.fillStyle = 'rgba(252, 245, 224, 0.88)';
      ctx.beginPath();
      ctx.ellipse(cx - cellW * 0.14, cy - cellH * 0.10, cellW * 0.18, cellH * 0.08, -0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(cx, cy - cellH * 0.18);
      ctx.lineTo(cx + cellW * 0.14, cy + cellH * 0.24);
      ctx.lineTo(cx - cellW * 0.16, cy + cellH * 0.24);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx + cellW * 0.02, cy - cellH * 0.22, cellW * 0.08, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 228, 128, 0.65)';
      ctx.lineWidth = Math.max(2, width / 170);
      ctx.beginPath();
      ctx.ellipse(cx + cellW * 0.02, cy - cellH * 0.34, cellW * 0.09, cellH * 0.03, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }
}

function createAngelSpriteTexture(): THREE.Texture {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    const size = 4;
    const data = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
      const idx = i * 4;
      data[idx] = 250;
      data[idx + 1] = 244;
      data[idx + 2] = 230;
      data[idx + 3] = 212;
    }
    const fallback = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    fallback.name = 'AngelSpriteFallbackTex';
    fallback.colorSpace = THREE.SRGBColorSpace;
    fallback.minFilter = THREE.LinearFilter;
    fallback.magFilter = THREE.LinearFilter;
    fallback.generateMipmaps = false;
    fallback.needsUpdate = true;
    return fallback;
  }

  const atlasPixels = new Uint8Array(ANGEL_RUNTIME_WIDTH * ANGEL_RUNTIME_HEIGHT * 4);
  const tex = new THREE.DataTexture(
    atlasPixels,
    ANGEL_RUNTIME_WIDTH,
    ANGEL_RUNTIME_HEIGHT,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.name = 'AngelSpriteAtlasTex';
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.flipY = false;
  tex.needsUpdate = true;

  let disposed = false;
  tex.addEventListener('dispose', () => {
    disposed = true;
  });

  const canvas = document.createElement('canvas');
  canvas.width = ANGEL_RUNTIME_WIDTH;
  canvas.height = ANGEL_RUNTIME_HEIGHT;
  const ctx = canvas.getContext('2d');

  // Paint immediate procedural angel silhouettes before async PNG decode finishes (BUG-ENT-10).
  if (ctx) {
    drawAngelFallbackCells(ctx, ANGEL_RUNTIME_WIDTH, ANGEL_RUNTIME_HEIGHT);
    uploadCanvasToFlippedDataTexture(
      ctx,
      ANGEL_RUNTIME_WIDTH,
      ANGEL_RUNTIME_HEIGHT,
      atlasPixels,
      tex,
      2,
    );
  }

  const isDisposed = (): boolean => disposed;
  const img = new Image();
  img.decoding = 'async';
  img.onload = () => {
    if (disposed || !ctx) return;
    decodeImageForAtlasDraw(img, isDisposed, (source) => {
      ctx.clearRect(0, 0, ANGEL_RUNTIME_WIDTH, ANGEL_RUNTIME_HEIGHT);
      ctx.drawImage(source, 0, 0, ANGEL_RUNTIME_WIDTH, ANGEL_RUNTIME_HEIGHT);
      uploadCanvasToFlippedDataTexture(
        ctx,
        ANGEL_RUNTIME_WIDTH,
        ANGEL_RUNTIME_HEIGHT,
        atlasPixels,
        tex,
        2,
      );
    });
  };
  img.onerror = () => {
    // Procedural fallback cells are already painted and uploaded.
  };
  img.src = angelSpritesUrl;

  return tex;
}

function createAngelSpriteMaterial(
  tex: THREE.Texture,
  uvRectUniform: { value: THREE.Vector4 },
  sharedUniforms: SharedLightingUniforms,
  label: string,
): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    map: tex,
    transparent: true,
    opacity: 1,
    // Soft translucent sprite with delicate halos (~68/255 alpha); avoid alphaTest: 0.5 clipping.
    alphaTest: 0.01,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
  mat.name = label;

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uUvRect = uvRectUniform;
    shader.uniforms.uBiomeTint = sharedUniforms.uBiomeTint;
    shader.uniforms.uBlizzardDim = sharedUniforms.uBlizzardDim;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <uv_pars_vertex>',
        `#include <uv_pars_vertex>
uniform vec4 uUvRect;`,
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
#ifdef USE_MAP
  vMapUv = uv * uUvRect.zw + uUvRect.xy;
#endif`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uBiomeTint;
uniform float uBlizzardDim;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
diffuseColor.rgb *= mix(vec3(1.0), uBiomeTint, 0.22) * (1.0 - uBlizzardDim * 0.28);`,
      );
  };
  mat.customProgramCacheKey = () => 'angel-sprite-sheet-v1';
  return mat;
}

function createSoftSparklePuffTexture(): THREE.DataTexture {
  const size = FX_TEX_SIZE;
  const data = new Uint8Array(size * size * 4);
  const half = (size - 1) * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const r = Math.hypot(dx, dy);
      const falloff = clamp(1 - r, 0, 1);
      const alpha = Math.round(falloff * falloff * (3 - 2 * falloff) * 238);
      const idx = (y * size + x) * 4;
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = alpha;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.name = 'AngelFxPuffTex';
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Animated 2.5D flanking angel billboard pair driven by the 4×3 (12-frame)
 * `angelSprites.png` sheet, paired with a warm glowing light ring encircling the
 * skier, slender golden light ribbons, sparkle motes, and a touchdown snow burst.
 * Non-blocking `departing` ascent anchors to touchdown world coordinates and is
 * `WORLD_REBASED` safe, zero-alloc per frame, and Node-headless safe.
 */
export class TransitionAngels {
  readonly rootGroup: THREE.Group;
  readonly leftAngelGroup: THREE.Group;
  readonly rightAngelGroup: THREE.Group;
  readonly ringGroup: THREE.Group;
  readonly fxMesh: THREE.InstancedMesh;
  readonly leftUvRect = new THREE.Vector4();
  readonly rightUvRect = new THREE.Vector4();

  private readonly gfx: GraphicsUtils;
  private readonly leftAngelMat: THREE.MeshBasicMaterial;
  private readonly rightAngelMat: THREE.MeshBasicMaterial;
  private readonly leftUvUniform: { value: THREE.Vector4 };
  private readonly rightUvUniform: { value: THREE.Vector4 };
  private readonly ringCoreMesh: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  private readonly ringAuraUniforms: {
    uTime: { value: number };
    uOpacity: { value: number };
    uExpand: { value: number };
  };
  private readonly leftBeamMesh: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
  private readonly rightBeamMesh: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
  private readonly beamMat: THREE.MeshBasicMaterial;

  private animClockSec = 0;
  private framePhase = 0;
  private wasDescending = false;
  private lastDepartHeadingRad = 0;
  private lastDepartScale = 1;
  private sparkleAccum = 0;
  private rngState = 0x2c4f8a19;

  private readonly fxPx = new Float32Array(MAX_ANGEL_FX_PARTICLES);
  private readonly fxPy = new Float32Array(MAX_ANGEL_FX_PARTICLES);
  private readonly fxPz = new Float32Array(MAX_ANGEL_FX_PARTICLES);
  private readonly fxVx = new Float32Array(MAX_ANGEL_FX_PARTICLES);
  private readonly fxVy = new Float32Array(MAX_ANGEL_FX_PARTICLES);
  private readonly fxVz = new Float32Array(MAX_ANGEL_FX_PARTICLES);
  private readonly fxAge = new Float32Array(MAX_ANGEL_FX_PARTICLES);
  private readonly fxLife = new Float32Array(MAX_ANGEL_FX_PARTICLES);
  private readonly fxSize = new Float32Array(MAX_ANGEL_FX_PARTICLES);
  private readonly fxCr = new Float32Array(MAX_ANGEL_FX_PARTICLES);
  private readonly fxCg = new Float32Array(MAX_ANGEL_FX_PARTICLES);
  private readonly fxCb = new Float32Array(MAX_ANGEL_FX_PARTICLES);
  private activeFxCount = 0;
  private fxOverwriteCursor = 0;

  constructor(
    gfx: GraphicsUtils,
    sharedUniforms: SharedLightingUniforms,
  ) {
    this.gfx = gfx;
    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'TransitionAngelsRoot';
    this.rootGroup.visible = false;

    computeAngelFrameUvRect(0, false, this.leftUvRect);
    computeAngelFrameUvRect(0, true, this.rightUvRect);
    this.leftUvUniform = { value: this.leftUvRect };
    this.rightUvUniform = { value: this.rightUvRect };

    const angelTex = createAngelSpriteTexture();
    const spriteGeo = new THREE.PlaneGeometry(ANGEL_SPRITE_SIZE_M, ANGEL_SPRITE_SIZE_M);
    spriteGeo.name = 'TransitionAngelSpriteGeo';

    this.leftAngelMat = createAngelSpriteMaterial(
      angelTex,
      this.leftUvUniform,
      sharedUniforms,
      'TransitionAngelLeftMat',
    );
    this.rightAngelMat = createAngelSpriteMaterial(
      angelTex,
      this.rightUvUniform,
      sharedUniforms,
      'TransitionAngelRightMat',
    );

    this.leftAngelGroup = new THREE.Group();
    this.leftAngelGroup.name = 'TransitionAngelLeft';
    const leftMesh = this.gfx.createMesh(
      spriteGeo,
      this.leftAngelMat,
      'TransitionAngelLeftSprite',
    );
    leftMesh.castShadow = false;
    leftMesh.receiveShadow = false;
    leftMesh.frustumCulled = false;
    leftMesh.renderOrder = 8;
    this.leftAngelGroup.add(leftMesh);

    this.rightAngelGroup = new THREE.Group();
    this.rightAngelGroup.name = 'TransitionAngelRight';
    const rightMesh = this.gfx.createMesh(
      spriteGeo,
      this.rightAngelMat,
      'TransitionAngelRightSprite',
    );
    rightMesh.castShadow = false;
    rightMesh.receiveShadow = false;
    rightMesh.frustumCulled = false;
    rightMesh.renderOrder = 8;
    this.rightAngelGroup.add(rightMesh);

    this.rootGroup.add(this.leftAngelGroup, this.rightAngelGroup);

    // Glowing horizontal light ring encircling skier waist/chest
    this.ringGroup = new THREE.Group();
    this.ringGroup.name = 'AngelLightRingGroup';
    this.ringAuraUniforms = {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uExpand: { value: 0 },
    };

    const auraGeo = new THREE.PlaneGeometry(2.85, 2.85);
    auraGeo.rotateX(-Math.PI * 0.5);
    auraGeo.name = 'AngelLightRingAuraGeo';
    const auraMat = new THREE.ShaderMaterial({
      name: 'AngelLightRingAuraMat',
      uniforms: this.ringAuraUniforms,
      vertexShader: RING_AURA_VERTEX_SHADER,
      fragmentShader: RING_AURA_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
      toneMapped: false,
    });
    const auraMesh = this.gfx.createMesh(auraGeo, auraMat, 'AngelLightRingAura');
    auraMesh.castShadow = false;
    auraMesh.receiveShadow = false;
    auraMesh.renderOrder = 6;

    const ringCoreGeo = new THREE.TorusGeometry(RING_RADIUS_M, 0.044, 8, 32);
    ringCoreGeo.rotateX(Math.PI * 0.5);
    ringCoreGeo.name = 'AngelLightRingCoreGeo';
    const ringCoreMat = new THREE.MeshBasicMaterial({
      color: '#fff4be',
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      fog: false,
    });
    ringCoreMat.name = 'AngelLightRingCoreMat';
    this.ringCoreMesh = this.gfx.createMesh(ringCoreGeo, ringCoreMat, 'AngelLightRingCore');
    this.ringCoreMesh.castShadow = false;
    this.ringCoreMesh.receiveShadow = false;
    this.ringCoreMesh.renderOrder = 7;

    this.ringGroup.add(auraMesh, this.ringCoreMesh);
    this.rootGroup.add(this.ringGroup);

    // Twin slender golden light ribbons connecting ring rim up to each angel's outstretched hands
    const beamGeo = new THREE.CylinderGeometry(0.02, 0.032, 1.0, 6);
    beamGeo.name = 'AngelLightRibbonGeo';
    this.beamMat = new THREE.MeshBasicMaterial({
      color: '#ffe994',
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      fog: false,
    });
    this.beamMat.name = 'AngelLightRibbonMat';
    this.leftBeamMesh = this.gfx.createMesh(beamGeo, this.beamMat, 'AngelLightRibbonLeft');
    this.leftBeamMesh.castShadow = false;
    this.leftBeamMesh.renderOrder = 6;
    this.rightBeamMesh = this.gfx.createMesh(beamGeo, this.beamMat, 'AngelLightRibbonRight');
    this.rightBeamMesh.castShadow = false;
    this.rightBeamMesh.renderOrder = 6;
    this.rootGroup.add(this.leftBeamMesh, this.rightBeamMesh);

    // Pooled sparkle + touchdown snow puff InstancedMesh
    const fxGeo = new THREE.PlaneGeometry(1, 1);
    fxGeo.name = 'AngelFxQuadGeo';
    const fxTex = createSoftSparklePuffTexture();
    const fxMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: fxTex,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      fog: false,
    });
    fxMat.name = 'AngelFxMat';
    this.fxMesh = this.gfx.createInstancedMesh(
      fxGeo,
      fxMat,
      MAX_ANGEL_FX_PARTICLES,
      'TransitionAngelsFxMesh',
    );
    this.fxMesh.renderOrder = 9;
    this.fxMesh.setColorAt(0, _color.setRGB(1, 1, 1));
    this.fxMesh.count = 0;
  }

  get currentFrameIndex(): number {
    return (
      ((Math.floor(this.framePhase) % ANGEL_SPRITE_FRAME_COUNT) + ANGEL_SPRITE_FRAME_COUNT) %
      ANGEL_SPRITE_FRAME_COUNT
    );
  }

  handleWorldRebased(dx: number, dy: number, dz: number): void {
    for (let i = 0; i < this.activeFxCount; i++) {
      this.fxPx[i] = this.fxPx[i]! - dx;
      this.fxPy[i] = this.fxPy[i]! - dy;
      this.fxPz[i] = this.fxPz[i]! - dz;
    }
  }

  reset(): void {
    this.rootGroup.visible = false;
    this.wasDescending = false;
    this.framePhase = 0;
    this.sparkleAccum = 0;
    this.activeFxCount = 0;
    this.fxOverwriteCursor = 0;
    this.fxMesh.count = 0;
    this.leftAngelMat.opacity = 1;
    this.rightAngelMat.opacity = 1;
    this.ringAuraUniforms.uOpacity.value = 0;
    this.ringAuraUniforms.uExpand.value = 0;
    computeAngelFrameUvRect(0, false, this.leftUvRect);
    computeAngelFrameUvRect(0, true, this.rightUvRect);
  }

  sync(
    simState: ReadonlySimState,
    alpha: number,
    frameDtSec: number,
    camera: THREE.Camera,
    skierVisualScale = 1,
  ): void {
    const dt = simState.paused ? 0 : clampFinite(frameDtSec, 0, 0.08, 0);
    if (dt > 0) {
      this.animClockSec += dt;
    }

    const tr = simState.campaign.transition;
    const safeScale =
      Number.isFinite(skierVisualScale) && skierVisualScale > 0 ? skierVisualScale : 1;

    if (tr.angelPhase === 'none') {
      this.wasDescending = false;
      this.rootGroup.visible = false;
      this.stepAndWriteParticles(dt, camera);
      return;
    }

    this.rootGroup.visible = true;

    const fps = tr.angelPhase === 'descending' ? 11.0 : 17.0;
    if (!simState.paused && dt > 0) {
      this.framePhase = (this.framePhase + dt * fps) % ANGEL_SPRITE_FRAME_COUNT;
    }
    const frameIdx = this.currentFrameIndex;
    computeAngelFrameUvRect(frameIdx, false, this.leftUvRect);
    computeAngelFrameUvRect(frameIdx, true, this.rightUvRect);

    if (tr.angelPhase === 'descending') {
      this.wasDescending = true;
      const t = clampFinite(alpha, 0, 1, 1);
      const interpX = lerp(simState.prevSkier.posX, simState.currSkier.posX, t);
      const interpY = lerp(simState.prevSkier.posY, simState.currSkier.posY, t);
      const interpZ = lerp(simState.prevSkier.posZ, simState.currSkier.posZ, t);
      const heading = lerpAngle(simState.prevSkier.headingRad, simState.currSkier.headingRad, t);
      this.lastDepartHeadingRad = heading;
      this.lastDepartScale = safeScale;

      const rightX = Math.cos(heading);
      const rightZ = -Math.sin(heading);
      const fwdX = -Math.sin(heading);
      const fwdZ = -Math.cos(heading);

      const bob = Math.sin(this.animClockSec * 3.1) * 0.08 * safeScale;
      const lateralOffset = 1.45 * safeScale;
      const angelY = interpY + 1.85 * safeScale + bob;
      const tilt = Math.sin(this.animClockSec * 2.6) * 0.04;

      this.placeAngelBillboard(
        this.leftAngelGroup,
        interpX - rightX * lateralOffset - fwdX * 0.1 * safeScale,
        angelY,
        interpZ - rightZ * lateralOffset - fwdZ * 0.1 * safeScale,
        camera.quaternion,
        tilt,
        safeScale,
      );
      this.placeAngelBillboard(
        this.rightAngelGroup,
        interpX + rightX * lateralOffset - fwdX * 0.1 * safeScale,
        angelY,
        interpZ + rightZ * lateralOffset - fwdZ * 0.1 * safeScale,
        camera.quaternion,
        -tilt,
        safeScale,
      );
      this.leftAngelMat.opacity = 1;
      this.rightAngelMat.opacity = 1;

      // Horizontal glowing ring around skier waist/chest
      const ringExpand =
        tr.angelProgress > 0.85 ? smootherstep(0.85, 1.0, tr.angelProgress) * 0.35 : 0;
      const ringPulse = 1 + Math.sin(this.animClockSec * 4.2) * 0.025 + ringExpand * 0.22;
      const ringY = interpY + 0.92 * safeScale;
      this.ringGroup.visible = true;
      this.ringGroup.position.set(interpX, ringY, interpZ);
      this.ringGroup.scale.setScalar(safeScale * ringPulse);
      this.ringAuraUniforms.uTime.value = this.animClockSec;
      this.ringAuraUniforms.uOpacity.value = 0.94;
      this.ringAuraUniforms.uExpand.value = ringExpand;
      this.ringCoreMesh.material.opacity = 0.92;

      // Twin gentle golden light ribbons bridging ring rim up to each angel's outstretched hands
      const rimDist = RING_RADIUS_M * safeScale * ringPulse;
      const handLateral = 0.80 * safeScale;
      const handY = angelY - 0.34 * safeScale;
      _ringLeft.set(interpX - rightX * rimDist, ringY, interpZ - rightZ * rimDist);
      _ringRight.set(interpX + rightX * rimDist, ringY, interpZ + rightZ * rimDist);
      this.leftBeamMesh.visible = true;
      this.rightBeamMesh.visible = true;
      this.beamMat.opacity = 0.52;
      this.updateBeam(
        this.leftBeamMesh,
        _ringLeft,
        interpX - rightX * handLateral - fwdX * 0.1 * safeScale,
        handY,
        interpZ - rightZ * handLateral - fwdZ * 0.1 * safeScale,
      );
      this.updateBeam(
        this.rightBeamMesh,
        _ringRight,
        interpX + rightX * handLateral - fwdX * 0.1 * safeScale,
        handY,
        interpZ + rightZ * handLateral - fwdZ * 0.1 * safeScale,
      );

      if (dt > 0) {
        this.sparkleAccum += dt * 18;
        while (this.sparkleAccum >= 1) {
          this.sparkleAccum -= 1;
          const ang = this.nextRand() * Math.PI * 2;
          const rad = (0.75 + this.nextRand() * 0.85) * safeScale;
          this.emitParticle(
            interpX + Math.cos(ang) * rad,
            ringY + (this.nextRand() - 0.35) * 1.4 * safeScale,
            interpZ + Math.sin(ang) * rad,
            (this.nextRand() - 0.5) * 0.7,
            0.9 + this.nextRand() * 0.8,
            (this.nextRand() - 0.5) * 0.7,
            0.55 + this.nextRand() * 0.35,
            0.22 + this.nextRand() * 0.22,
            1.0,
            0.94,
            0.66,
          );
        }
      }

      this.stepAndWriteParticles(dt, camera);
      return;
    }

    // Departing phase: anchored to touchdown coords so eager push-off never drags angels
    if (this.wasDescending) {
      this.wasDescending = false;
      this.emitTouchdownBurst(
        tr.angelAnchorX,
        tr.angelAnchorY,
        tr.angelAnchorZ,
        this.lastDepartScale,
      );
    }

    const u = clampFinite(tr.angelProgress, 0, 1, 0);
    const s = this.lastDepartScale;
    const h = this.lastDepartHeadingRad;
    const rightX = Math.cos(h);
    const rightZ = -Math.sin(h);
    const fwdX = -Math.sin(h);
    const fwdZ = -Math.cos(h);

    const climbEase = u * u * (2.4 - 1.4 * u);
    const spreadEase = smootherstep(0, 1, u);
    const lateralOffset = lerp(1.45 * s, 4.0 * s, spreadEase);
    const heightOffset = lerp(1.85 * s, 18.5 * s, climbEase);
    const fwdDrift = 1.6 * spreadEase;
    const bank = 0.24 * spreadEase;
    const fadeOpacity = u > 0.90 ? clamp(1 - smootherstep(0.90, 1.0, u), 0, 1) : 1;

    this.placeAngelBillboard(
      this.leftAngelGroup,
      tr.angelAnchorX - rightX * lateralOffset + fwdX * fwdDrift,
      tr.angelAnchorY + heightOffset,
      tr.angelAnchorZ - rightZ * lateralOffset + fwdZ * fwdDrift,
      camera.quaternion,
      bank,
      s,
    );
    this.placeAngelBillboard(
      this.rightAngelGroup,
      tr.angelAnchorX + rightX * lateralOffset + fwdX * fwdDrift,
      tr.angelAnchorY + heightOffset,
      tr.angelAnchorZ + rightZ * lateralOffset + fwdZ * fwdDrift,
      camera.quaternion,
      -bank,
      s,
    );
    this.leftAngelMat.opacity = fadeOpacity;
    this.rightAngelMat.opacity = fadeOpacity;

    const ringFade = 1 - smootherstep(0.0, 0.35, u);
    if (ringFade > 0.005) {
      this.ringGroup.visible = true;
      this.ringGroup.position.set(tr.angelAnchorX, tr.angelAnchorY + 0.92 * s, tr.angelAnchorZ);
      this.ringGroup.scale.setScalar(s * (1.0 + u * 0.85));
      this.ringAuraUniforms.uTime.value = this.animClockSec;
      this.ringAuraUniforms.uOpacity.value = 0.94 * ringFade;
      this.ringAuraUniforms.uExpand.value = u * 1.4;
      this.ringCoreMesh.material.opacity = 0.92 * ringFade;

      this.leftBeamMesh.visible = true;
      this.rightBeamMesh.visible = true;
      this.beamMat.opacity = 0.52 * ringFade;
      const rimDist = RING_RADIUS_M * s * (1.0 + u * 0.85);
      _ringLeft.set(
        tr.angelAnchorX - rightX * rimDist,
        tr.angelAnchorY + 0.92 * s,
        tr.angelAnchorZ - rightZ * rimDist,
      );
      _ringRight.set(
        tr.angelAnchorX + rightX * rimDist,
        tr.angelAnchorY + 0.92 * s,
        tr.angelAnchorZ + rightZ * rimDist,
      );
      this.updateBeam(
        this.leftBeamMesh,
        _ringLeft,
        this.leftAngelGroup.position.x + rightX * 0.6 * s,
        this.leftAngelGroup.position.y - 0.34 * s,
        this.leftAngelGroup.position.z + rightZ * 0.6 * s,
      );
      this.updateBeam(
        this.rightBeamMesh,
        _ringRight,
        this.rightAngelGroup.position.x - rightX * 0.6 * s,
        this.rightAngelGroup.position.y - 0.34 * s,
        this.rightAngelGroup.position.z - rightZ * 0.6 * s,
      );
    } else {
      this.ringGroup.visible = false;
      this.leftBeamMesh.visible = false;
      this.rightBeamMesh.visible = false;
    }

    if (dt > 0 && u < 0.85) {
      this.sparkleAccum += dt * 16;
      while (this.sparkleAccum >= 1) {
        this.sparkleAccum -= 1;
        const src =
          this.nextRand() < 0.5 ? this.leftAngelGroup.position : this.rightAngelGroup.position;
        this.emitParticle(
          src.x + (this.nextRand() - 0.5) * 0.6,
          src.y + (this.nextRand() - 0.5) * 0.35,
          src.z + (this.nextRand() - 0.5) * 0.6,
          (this.nextRand() - 0.5) * 0.8,
          -0.4 - this.nextRand() * 0.6,
          (this.nextRand() - 0.5) * 0.8,
          0.55 + this.nextRand() * 0.25,
          0.24 + this.nextRand() * 0.2,
          1.0,
          0.95,
          0.74,
        );
      }
    }

    this.stepAndWriteParticles(dt, camera);
  }

  private placeAngelBillboard(
    group: THREE.Group,
    x: number,
    y: number,
    z: number,
    camQuat: THREE.Quaternion,
    bankRad: number,
    scale: number,
  ): void {
    group.position.set(x, y, z);
    group.quaternion.copy(camQuat);
    if (Math.abs(bankRad) > 1e-4) {
      _tiltQuat.setFromAxisAngle(_fwdAxis, bankRad);
      group.quaternion.multiply(_tiltQuat);
    }
    group.scale.setScalar(scale);
  }

  private updateBeam(
    mesh: THREE.Mesh,
    start: THREE.Vector3,
    endX: number,
    endY: number,
    endZ: number,
  ): void {
    _beamStart.copy(start);
    _beamEnd.set(endX, endY, endZ);
    _beamDir.subVectors(_beamEnd, _beamStart);
    const len = _beamDir.length();
    if (len < 0.05) {
      mesh.visible = false;
      return;
    }
    _beamMid.addVectors(_beamStart, _beamEnd).multiplyScalar(0.5);
    _beamDir.multiplyScalar(1 / len);
    mesh.position.copy(_beamMid);
    mesh.quaternion.setFromUnitVectors(_upAxis, _beamDir);
    mesh.scale.set(1, len, 1);
  }

  private emitTouchdownBurst(x: number, y: number, z: number, scale: number): void {
    const count = 14;
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + (this.nextRand() - 0.5) * 0.22;
      const cosA = Math.cos(ang);
      const sinA = Math.sin(ang);
      const rad = 0.55 * scale;
      this.emitParticle(
        x + cosA * rad,
        y + 0.18,
        z + sinA * rad,
        cosA * (2.6 + this.nextRand() * 1.6),
        0.8 + this.nextRand() * 1.0,
        sinA * (2.6 + this.nextRand() * 1.6),
        0.48 + this.nextRand() * 0.28,
        0.55 + this.nextRand() * 0.45,
        0.95,
        0.98,
        1.0,
      );
    }
  }

  private emitParticle(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    size: number,
    r: number,
    g: number,
    b: number,
  ): void {
    let idx = this.activeFxCount;
    if (idx >= MAX_ANGEL_FX_PARTICLES) {
      idx = this.fxOverwriteCursor;
      this.fxOverwriteCursor = (this.fxOverwriteCursor + 1) % MAX_ANGEL_FX_PARTICLES;
    } else {
      this.activeFxCount++;
    }
    this.fxPx[idx] = x;
    this.fxPy[idx] = y;
    this.fxPz[idx] = z;
    this.fxVx[idx] = vx;
    this.fxVy[idx] = vy;
    this.fxVz[idx] = vz;
    this.fxAge[idx] = 0;
    this.fxLife[idx] = life;
    this.fxSize[idx] = size;
    this.fxCr[idx] = r;
    this.fxCg[idx] = g;
    this.fxCb[idx] = b;
  }

  private stepAndWriteParticles(dt: number, camera: THREE.Camera): void {
    if (this.activeFxCount === 0) {
      this.fxMesh.count = 0;
      return;
    }

    _quat.copy(camera.quaternion);
    let i = 0;
    while (i < this.activeFxCount) {
      const nextAge = this.fxAge[i]! + dt;
      const life = this.fxLife[i]!;
      if (nextAge >= life) {
        const last = --this.activeFxCount;
        if (i !== last) {
          this.fxPx[i] = this.fxPx[last]!;
          this.fxPy[i] = this.fxPy[last]!;
          this.fxPz[i] = this.fxPz[last]!;
          this.fxVx[i] = this.fxVx[last]!;
          this.fxVy[i] = this.fxVy[last]!;
          this.fxVz[i] = this.fxVz[last]!;
          this.fxAge[i] = this.fxAge[last]!;
          this.fxLife[i] = this.fxLife[last]!;
          this.fxSize[i] = this.fxSize[last]!;
          this.fxCr[i] = this.fxCr[last]!;
          this.fxCg[i] = this.fxCg[last]!;
          this.fxCb[i] = this.fxCb[last]!;
        }
        continue;
      }

      this.fxAge[i] = nextAge;
      const dampFactor = Math.exp(-2.1 * dt);
      this.fxVx[i] = this.fxVx[i]! * dampFactor;
      this.fxVy[i] = this.fxVy[i]! * dampFactor;
      this.fxVz[i] = this.fxVz[i]! * dampFactor;
      this.fxPx[i] = this.fxPx[i]! + this.fxVx[i]! * dt;
      this.fxPy[i] = this.fxPy[i]! + this.fxVy[i]! * dt;
      this.fxPz[i] = this.fxPz[i]! + this.fxVz[i]! * dt;

      const u = clamp(nextAge / life, 0, 1);
      const s = this.fxSize[i]! * (0.65 + Math.sin(u * Math.PI) * 0.9) * (1 - u * 0.45);
      _pos.set(this.fxPx[i]!, this.fxPy[i]!, this.fxPz[i]!);
      _scale.set(s, s, 1);
      _mat4.compose(_pos, _quat, _scale);
      this.fxMesh.setMatrixAt(i, _mat4);
      _color.setRGB(this.fxCr[i]!, this.fxCg[i]!, this.fxCb[i]!);
      this.fxMesh.setColorAt(i, _color);
      i++;
    }

    this.fxMesh.count = this.activeFxCount;
    if (this.activeFxCount > 0) {
      markAttributeUploadRange(this.fxMesh.instanceMatrix, 0, this.activeFxCount * 16);
      if (this.fxMesh.instanceColor) {
        markAttributeUploadRange(this.fxMesh.instanceColor, 0, this.activeFxCount * 3);
      }
    }
  }

  private nextRand(): number {
    let t = (this.rngState += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  dispose(): void {
    this.gfx.disposeObject(this.rootGroup);
    this.gfx.disposeObject(this.fxMesh);
  }
}
