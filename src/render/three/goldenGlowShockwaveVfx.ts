import * as THREE from 'three';
import { clamp } from '../../core/math';
import type { GraphicsUtils } from './graphicsUtils';

export const GOLDEN_GLOW_SHOCKWAVE_DURATION_SEC = 0.72;

const SPARKLE_COUNT = 10;
const _toCam = new THREE.Vector3();

const RING_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const RING_FRAGMENT_SHADER = /* glsl */ `
uniform float uProgress;
uniform float uOpacity;
uniform float uSeed;

varying vec2 vUv;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float ang = r > 1e-4 ? atan(p.y, p.x) : 0.0;

  float pClamped = clamp(uProgress, 0.0, 1.0);
  float ringCenter = 0.76;
  float halfWidth = mix(0.11, 0.055, pClamped);
  float dMain = abs(r - ringCenter) / halfWidth;
  float wave = 0.84 + 0.16 * sin(ang * 6.0 - pClamped * 7.5 + uSeed);
  float coreBand = exp(-dMain * dMain * 2.1);
  float auraBand = exp(-dMain * dMain * 0.52) * 0.62;

  float echoCenter = mix(0.50, 0.62, pClamped);
  float dEcho = abs(r - echoCenter) / (halfWidth * 0.85);
  float echoBand = exp(-dEcho * dEcho * 1.35) * 0.46 * (1.0 - pClamped * 0.65);

  float outerFade = 1.0 - smoothstep(0.84, 0.995, r);
  float totalGlow = (coreBand + auraBand * wave + echoBand) * outerFade;

  vec3 amberCol = vec3(0.93, 0.58, 0.08);
  vec3 goldCol = vec3(1.0, 0.80, 0.24);
  vec3 creamCol = vec3(1.0, 0.97, 0.80);

  vec3 col = mix(amberCol, goldCol, clamp(auraBand + coreBand * 0.65, 0.0, 1.0));
  col = mix(col, creamCol, clamp(coreBand * 0.88, 0.0, 1.0));

  float alpha = clamp(totalGlow * uOpacity, 0.0, 1.0);
  gl_FragColor = vec4(col, alpha);
}
`;

const SUNBURST_FRAGMENT_SHADER = /* glsl */ `
uniform float uProgress;
uniform float uOpacity;
uniform float uSeed;

varying vec2 vUv;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float ang = r > 1e-4 ? atan(p.y, p.x) : 0.0;

  float sunT = clamp(uProgress, 0.0, 1.0);
  float raysPrimary = 0.5 + 0.5 * cos(ang * 12.0 + sunT * 1.8 + uSeed);
  float raysSecondary = 0.5 + 0.5 * cos(ang * 7.0 - sunT * 1.2 + uSeed * 1.7);
  float rayMask = 0.52 + 0.48 * (raysPrimary * 0.7 + raysSecondary * 0.3);

  float innerFlash = exp(-r * r * 7.2);
  float softHalo = exp(-r * r * 2.4) * 0.65;
  float borderFade = 1.0 - smoothstep(0.76, 0.995, r);
  float alpha = clamp((innerFlash * 0.85 + softHalo * rayMask) * borderFade * uOpacity, 0.0, 0.92);

  vec3 amberCol = vec3(0.95, 0.62, 0.12);
  vec3 goldCol = vec3(1.0, 0.84, 0.30);
  vec3 creamCol = vec3(1.0, 0.98, 0.84);
  vec3 col = mix(amberCol, goldCol, clamp(softHalo * 1.15, 0.0, 1.0));
  col = mix(col, creamCol, clamp(innerFlash * 0.92, 0.0, 1.0));

  gl_FragColor = vec4(col, alpha);
}
`;

const SPARKLES_VERTEX_SHADER = /* glsl */ `
attribute vec4 aSparkle;

uniform float uProgress;
uniform float uSeed;

varying vec2 vUv;

void main() {
  float p = clamp(uProgress, 0.0, 1.0);
  float inv = 1.0 - p;
  float easeOut = 1.0 - inv * inv * inv;
  float ang = aSparkle.x + uSeed * 0.65;
  float r = mix(aSparkle.y, aSparkle.z, easeOut);
  vec2 center = vec2(cos(ang), sin(ang)) * r;
  float twinkle = 0.65 + 0.35 * sin(p * 18.0 + aSparkle.w);
  vec3 localPos = vec3(center + position.xy * twinkle * (1.1 - 0.35 * p), position.z);
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(localPos, 1.0);
}
`;

const SPARKLES_FRAGMENT_SHADER = /* glsl */ `
uniform float uOpacity;

varying vec2 vUv;

void main() {
  vec2 q = vUv * 2.0 - 1.0;
  float ax = abs(q.x);
  float ay = abs(q.y);
  float r = length(q);

  float hRay = exp(-ay * 10.0) * clamp(1.0 - ax, 0.0, 1.0);
  float vRay = exp(-ax * 10.0) * clamp(1.0 - ay, 0.0, 1.0);
  float core = exp(-r * r * 10.0);
  float edgeFade = smoothstep(1.0, 0.72, max(ax, ay));
  float star = clamp(core + (hRay + vRay) * 0.92, 0.0, 1.0) * edgeFade;

  vec3 warmBorder = vec3(0.96, 0.66, 0.14);
  vec3 creamCore = vec3(1.0, 0.98, 0.84);
  vec3 col = mix(warmBorder, creamCore, clamp(core * 1.1 + (hRay + vRay) * 0.45, 0.0, 1.0));

  gl_FragColor = vec4(col, clamp(star * uOpacity, 0.0, 1.0));
}
`;

function buildShockwaveSparklesGeometry(): THREE.BufferGeometry {
  const positions = new Float32Array(SPARKLE_COUNT * 4 * 3);
  const normals = new Float32Array(SPARKLE_COUNT * 4 * 3);
  const uvs = new Float32Array(SPARKLE_COUNT * 4 * 2);
  const sparkleAttrs = new Float32Array(SPARKLE_COUNT * 4 * 4);
  const indices: number[] = [];

  for (let i = 0; i < SPARKLE_COUNT; i++) {
    const unit = ((i * 0.61803398875) % 1 + 1) % 1;
    const angleRad = (i / SPARKLE_COUNT) * Math.PI * 2 + (unit - 0.5) * 0.34;
    const startR = 0.85 + 0.5 * ((i % 3) / 2);
    const endR = 2.8 + 1.7 * unit;
    const phase = i * 0.73;
    const size = 0.24 + 0.18 * (1 - (i % 3) * 0.28);

    const corners: readonly [number, number, number, number][] = [
      [-size, -size, 0, 0],
      [size, -size, 1, 0],
      [size, size, 1, 1],
      [-size, size, 0, 1],
    ];

    const vBase = i * 4;
    for (let c = 0; c < 4; c++) {
      const [qx, qy, qu, qv] = corners[c]!;
      const pIdx = (vBase + c) * 3;
      positions[pIdx] = qx;
      positions[pIdx + 1] = qy;
      positions[pIdx + 2] = 0;

      normals[pIdx] = 0;
      normals[pIdx + 1] = 0;
      normals[pIdx + 2] = 1;

      const uvIdx = (vBase + c) * 2;
      uvs[uvIdx] = qu;
      uvs[uvIdx + 1] = qv;

      const aIdx = (vBase + c) * 4;
      sparkleAttrs[aIdx] = angleRad;
      sparkleAttrs[aIdx + 1] = startR;
      sparkleAttrs[aIdx + 2] = endR;
      sparkleAttrs[aIdx + 3] = phase;
    }

    indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
  }

  const geo = new THREE.BufferGeometry();
  geo.name = 'GoldenGlowSparklesGeo';
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aSparkle', new THREE.BufferAttribute(sparkleAttrs, 4));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Expanding golden shockwave ring, warm backlight sunburst halo, and outward star glints
 * triggered around the skier when passing through a slalom gate into Golden Glow.
 * Zero per-frame heap allocations; 0 draw calls when inactive.
 */
export class GoldenGlowShockwaveVfx {
  readonly rootGroup: THREE.Group;
  readonly ringMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  readonly sunburstMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  readonly sparklesMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

  private readonly gfx: GraphicsUtils;
  private readonly ringUniforms: {
    uProgress: { value: number };
    uOpacity: { value: number };
    uSeed: { value: number };
  };
  private readonly sunburstUniforms: {
    uProgress: { value: number };
    uOpacity: { value: number };
    uSeed: { value: number };
  };
  private readonly sparklesUniforms: {
    uProgress: { value: number };
    uOpacity: { value: number };
    uSeed: { value: number };
  };

  private timerSec = 0;
  private triggerCount = 0;

  constructor(gfx: GraphicsUtils) {
    this.gfx = gfx;
    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'GoldenGlowShockwaveVfxGroup';
    this.rootGroup.visible = false;

    this.ringUniforms = {
      uProgress: { value: 0 },
      uOpacity: { value: 0 },
      uSeed: { value: 0 },
    };
    this.sunburstUniforms = {
      uProgress: { value: 0 },
      uOpacity: { value: 0 },
      uSeed: { value: 0 },
    };
    this.sparklesUniforms = {
      uProgress: { value: 0 },
      uOpacity: { value: 0 },
      uSeed: { value: 0 },
    };

    const ringGeo = new THREE.PlaneGeometry(2, 2);
    ringGeo.name = 'GoldenGlowRingGeo';
    const ringMat = new THREE.ShaderMaterial({
      name: 'GoldenGlowShockwaveRingMat',
      uniforms: this.ringUniforms,
      vertexShader: RING_VERTEX_SHADER,
      fragmentShader: RING_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      fog: false,
      toneMapped: false,
    });
    this.ringMesh = this.gfx.createMesh(ringGeo, ringMat, 'GoldenGlowShockwaveRingMesh');
    this.ringMesh.frustumCulled = false;
    this.ringMesh.castShadow = false;
    this.ringMesh.receiveShadow = false;
    this.ringMesh.renderOrder = 12;
    this.ringMesh.visible = false;

    const sunburstGeo = new THREE.PlaneGeometry(2, 2);
    sunburstGeo.name = 'GoldenGlowSunburstGeo';
    const sunburstMat = new THREE.ShaderMaterial({
      name: 'GoldenGlowSunburstMat',
      uniforms: this.sunburstUniforms,
      vertexShader: RING_VERTEX_SHADER,
      fragmentShader: SUNBURST_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      fog: false,
      toneMapped: false,
    });
    this.sunburstMesh = this.gfx.createMesh(sunburstGeo, sunburstMat, 'GoldenGlowSunburstMesh');
    this.sunburstMesh.position.set(0, 0, -0.7);
    this.sunburstMesh.frustumCulled = false;
    this.sunburstMesh.castShadow = false;
    this.sunburstMesh.receiveShadow = false;
    this.sunburstMesh.renderOrder = 10;
    this.sunburstMesh.visible = false;

    const sparklesGeo = buildShockwaveSparklesGeometry();
    const sparklesMat = new THREE.ShaderMaterial({
      name: 'GoldenGlowSparklesMat',
      uniforms: this.sparklesUniforms,
      vertexShader: SPARKLES_VERTEX_SHADER,
      fragmentShader: SPARKLES_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      fog: false,
      toneMapped: false,
    });
    this.sparklesMesh = this.gfx.createMesh(sparklesGeo, sparklesMat, 'GoldenGlowSparklesMesh');
    this.sparklesMesh.position.set(0, 0, 0.02);
    this.sparklesMesh.frustumCulled = false;
    this.sparklesMesh.castShadow = false;
    this.sparklesMesh.receiveShadow = false;
    this.sparklesMesh.renderOrder = 13;
    this.sparklesMesh.visible = false;

    this.rootGroup.add(this.sunburstMesh, this.ringMesh, this.sparklesMesh);
  }

  get isActive(): boolean {
    return this.timerSec > 0;
  }

  get progress(): number {
    if (this.timerSec <= 0) return 0;
    return clamp(
      (GOLDEN_GLOW_SHOCKWAVE_DURATION_SEC - this.timerSec) / GOLDEN_GLOW_SHOCKWAVE_DURATION_SEC,
      0,
      1,
    );
  }

  trigger(): void {
    this.timerSec = GOLDEN_GLOW_SHOCKWAVE_DURATION_SEC;
    this.triggerCount += 1;
    const hash = Math.sin(this.triggerCount * 12.9898) * 43758.5453;
    const seed = (hash - Math.floor(hash)) * Math.PI * 2;

    this.ringUniforms.uProgress.value = 0;
    this.ringUniforms.uOpacity.value = 0.45;
    this.ringUniforms.uSeed.value = seed;

    this.sunburstUniforms.uProgress.value = 0;
    this.sunburstUniforms.uOpacity.value = 0.45;
    this.sunburstUniforms.uSeed.value = seed;

    this.sparklesUniforms.uProgress.value = 0;
    this.sparklesUniforms.uOpacity.value = 0.45;
    this.sparklesUniforms.uSeed.value = seed;

    this.rootGroup.visible = true;
    this.ringMesh.visible = true;
    this.sunburstMesh.visible = true;
    this.sparklesMesh.visible = true;
  }

  reset(): void {
    this.timerSec = 0;
    this.ringUniforms.uProgress.value = 0;
    this.ringUniforms.uOpacity.value = 0;
    this.sunburstUniforms.uProgress.value = 0;
    this.sunburstUniforms.uOpacity.value = 0;
    this.sparklesUniforms.uProgress.value = 0;
    this.sparklesUniforms.uOpacity.value = 0;
    this.ringMesh.scale.setScalar(1);
    this.sunburstMesh.scale.setScalar(1);
    this.rootGroup.scale.setScalar(1);
    this.ringMesh.visible = false;
    this.sunburstMesh.visible = false;
    this.sparklesMesh.visible = false;
    this.rootGroup.visible = false;
  }

  sync(
    skierX: number,
    skierY: number,
    skierZ: number,
    skierScale: number,
    camera: THREE.Camera,
    dtSec: number,
  ): void {
    if (this.timerSec <= 0) {
      if (this.rootGroup.visible) {
        this.reset();
      }
      return;
    }

    const dt = Number.isFinite(dtSec) && dtSec > 0 ? dtSec : 0;
    const elapsed = clamp(
      GOLDEN_GLOW_SHOCKWAVE_DURATION_SEC - this.timerSec,
      0,
      GOLDEN_GLOW_SHOCKWAVE_DURATION_SEC,
    );
    const normT = elapsed / GOLDEN_GLOW_SHOCKWAVE_DURATION_SEC;
    const safeScale = Number.isFinite(skierScale) && skierScale > 0 ? skierScale : 1;

    const anchorY = skierY + 1.15 * safeScale;
    _toCam.set(
      camera.position.x - skierX,
      camera.position.y - anchorY,
      camera.position.z - skierZ,
    );
    const lenSq = _toCam.lengthSq();
    if (lenSq > 1e-6) {
      _toCam.multiplyScalar((0.25 * safeScale) / Math.sqrt(lenSq));
    } else {
      _toCam.set(0, 0, 0.25 * safeScale);
    }

    this.rootGroup.position.set(skierX + _toCam.x, anchorY + _toCam.y, skierZ + _toCam.z);
    this.rootGroup.quaternion.copy(camera.quaternion);
    this.rootGroup.scale.setScalar(safeScale);

    const punchSplit = 0.045 / GOLDEN_GLOW_SHOCKWAVE_DURATION_SEC;
    let fadeEnvelope: number;
    if (normT < punchSplit) {
      fadeEnvelope = 0.45 + 0.55 * clamp(normT / punchSplit, 0, 1);
    } else if (normT <= 0.28) {
      fadeEnvelope = 1;
    } else {
      const fadeU = clamp((normT - 0.28) / 0.72, 0, 1);
      fadeEnvelope = (1 - fadeU) * (1 - fadeU);
    }

    const invNorm = 1 - normT;
    const easeOut = 1 - invNorm * invNorm * invNorm;
    const ringScale = 1.25 + (4.6 - 1.25) * easeOut;

    this.ringMesh.scale.setScalar(ringScale);
    this.ringUniforms.uProgress.value = normT;
    this.ringUniforms.uOpacity.value = 0.96 * fadeEnvelope;
    this.ringMesh.visible = true;

    this.sparklesUniforms.uProgress.value = normT;
    this.sparklesUniforms.uOpacity.value = 0.95 * fadeEnvelope;
    this.sparklesMesh.visible = true;

    if (normT < 0.68) {
      const sunT = clamp(normT / 0.68, 0, 1);
      const invSun = 1 - sunT;
      const sunEase = 1 - invSun * invSun * invSun;
      const sunScale = 1.45 + (2.75 - 1.45) * sunEase;
      this.sunburstMesh.scale.setScalar(sunScale);
      this.sunburstUniforms.uProgress.value = sunT;
      this.sunburstUniforms.uOpacity.value = fadeEnvelope * (1 - sunT * sunT);
      this.sunburstMesh.visible = true;
    } else {
      this.sunburstUniforms.uOpacity.value = 0;
      this.sunburstMesh.visible = false;
    }

    this.rootGroup.visible = true;

    this.timerSec = Math.max(0, this.timerSec - dt);
    if (this.timerSec === 0) {
      this.reset();
    }
  }

  dispose(): void {
    this.gfx.disposeObject(this.rootGroup);
  }
}
