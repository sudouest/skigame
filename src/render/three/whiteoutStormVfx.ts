import * as THREE from 'three';
import { clampFinite, positiveFiniteOr } from '../../core/math';
import type { ReadonlySimState } from '../../sim/contracts';
import type { GraphicsUtils } from './graphicsUtils';

const WHITEOUT_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const WHITEOUT_FRAGMENT_SHADER = /* glsl */ `
uniform float uIntensity;
uniform float uDaylight;
uniform float uOpening;
uniform float uTime;
uniform float uAspect;

varying vec2 vUv;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm2(vec2 p) {
  mat2 rot = mat2(0.84, 0.54, -0.54, 0.84);
  float val = 0.58 * valueNoise(p);
  p = rot * p * 2.03 + vec2(13.7, 7.9);
  val += 0.31 * valueNoise(p);
  return val;
}

float fbm3(vec2 p) {
  float val = 0.0;
  float amp = 0.52;
  mat2 rot = mat2(0.84, 0.54, -0.54, 0.84);
  for (int i = 0; i < 3; i++) {
    val += amp * valueNoise(p);
    p = rot * p * 2.03 + vec2(13.7, 7.9);
    amp *= 0.48;
  }
  return val;
}

float evalWindRibbon(vec2 p, float baseY, float slope, float freq, float speed, float width, float phase) {
  float wave =
    sin(p.x * freq + uTime * speed + phase) * 0.095 +
    sin(p.x * freq * 2.15 + uTime * speed * 1.45 - phase * 0.7) * 0.042 +
    (valueNoise(vec2(p.x * 1.9 + uTime * speed * 0.55, phase)) - 0.5) * 0.09;
  float yCurve = baseY + p.x * slope + wave;
  float d = p.y - yCurve;
  float crest = exp(-(d * d) / max(1e-4, width * width));
  float troughOffset = d + width * 1.25;
  float trough = exp(-(troughOffset * troughOffset) / max(1e-4, width * width * 2.8));
  return crest - trough * 0.42;
}

float evalSnowStreaks(vec2 p, float scaleX, float scaleY, float scrollX, float scrollY, float seed, float thresh) {
  vec2 q = vec2(p.x * scaleX + uTime * scrollX, p.y * scaleY + uTime * scrollY + seed);
  vec2 cell = floor(q);
  vec2 f = fract(q);
  float rnd = hash21(cell + seed);
  if (rnd < thresh) return 0.0;
  float rnd2 = hash21(cell * 1.7 + seed + 9.2);
  vec2 center = vec2(0.2 + rnd2 * 0.6, 0.15 + fract(rnd * 17.3) * 0.7);
  vec2 d = f - center;
  d.x *= 0.42;
  d.y *= 1.85;
  float flake = exp(-dot(d, d) * 28.0);
  return flake * (0.6 + 0.4 * fract(rnd * 31.7));
}

void main() {
  float intensity = clamp(uIntensity, 0.0, 1.0);
  if (intensity <= 0.001) discard;

  float safeAspect = max(0.5, uAspect);
  vec2 p = vec2((vUv.x - 0.5) * safeAspect, vUv.y - 0.5);

  // Domain-warped swirling cloud coordinates flowing diagonally right-to-left (PERF-ENT-05: 7 octaves vs 12)
  vec2 warpInputA = p * 2.1 + vec2(uTime * 0.95, uTime * 0.16);
  vec2 warpInputB = p * 2.6 + vec2(uTime * 1.32 + 4.3, -uTime * 0.22 + 1.8);
  vec2 warp = vec2(fbm2(warpInputA), fbm2(warpInputB)) - 0.5;

  float driftA = fbm3(p * vec2(1.75, 2.55) + warp * 1.35 + vec2(uTime * 1.45, uTime * 0.24));
  float driftB = fbm2(p * vec2(2.8, 3.6) - warp * 1.1 + vec2(uTime * 2.05 + 7.1, uTime * 0.31));
  float cloudField = clamp(driftA * 0.62 + driftB * 0.48, 0.0, 1.0);

  // Nighttime moonlit blizzard -> frosty alpine dawn -> bright daytime icy whiteout
  float daylight = clamp(uDaylight, 0.0, 1.0);
  float dawnPulse = sin(daylight * 3.14159265);
  vec3 dawnFrostTint = vec3(0.92, 0.83, 0.84);

  vec3 glacialShadow = mix(vec3(0.08, 0.16, 0.29), vec3(0.72, 0.84, 0.94), daylight);
  vec3 coolMist = mix(vec3(0.15, 0.27, 0.44), vec3(0.84, 0.92, 0.98), daylight);
  vec3 snowBright = mix(vec3(0.32, 0.48, 0.68), vec3(0.97, 0.99, 1.0), daylight);
  snowBright = mix(snowBright, dawnFrostTint, dawnPulse * 0.20);
  vec3 col = mix(glacialShadow, coolMist, smoothstep(0.18, 0.58, cloudField));
  col = mix(col, snowBright, smoothstep(0.54, 0.92, cloudField));

  // Sweeping curved wind ribbons with luminous snow crests and deep/cool troughs
  float ribbonUpper = evalWindRibbon(p + warp * 0.18, 0.20, -0.09, 2.25, 2.4, 0.068, 0.4);
  float ribbonMid = evalWindRibbon(p + warp * 0.22, -0.02, -0.14, 1.85, 3.05, 0.082, 2.6);
  float ribbonLower = evalWindRibbon(p + warp * 0.16, -0.25, -0.06, 2.55, 2.15, 0.060, 4.9);
  float ribbonSignal = clamp(ribbonUpper * 0.95 + ribbonMid * 0.88 + ribbonLower * 0.72, -0.75, 1.4);

  vec3 troughColor = mix(vec3(0.05, 0.11, 0.22), vec3(0.64, 0.79, 0.92), daylight);
  vec3 ribbonCrestColor = mix(vec3(0.56, 0.73, 0.90), vec3(1.0), daylight);
  ribbonCrestColor = mix(ribbonCrestColor, dawnFrostTint, dawnPulse * 0.20);
  float troughMask = clamp(-ribbonSignal, 0.0, 1.0);
  float crestMask = clamp(ribbonSignal, 0.0, 1.0);
  col = mix(col, troughColor, troughMask * 0.58);
  col = mix(col, ribbonCrestColor, crestMask * 0.72);

  // Diagonal swirling shear bands
  float swirlArc = sin((p.x * 3.1 - p.y * 4.4) + warp.x * 3.8 + uTime * 2.8) * 0.5 + 0.5;
  vec3 shearBright = mix(vec3(0.45, 0.62, 0.80), vec3(0.99, 1.0, 1.0), daylight);
  vec3 shearDark = mix(vec3(0.07, 0.14, 0.26), vec3(0.69, 0.82, 0.93), daylight);
  col = mix(col, shearBright, smoothstep(0.68, 0.98, swirlArc) * 0.24);
  col = mix(col, shearDark, smoothstep(0.32, 0.04, swirlArc) * 0.18);

  // Dual-layer rapid blowing snow streaks & swirling flurries
  vec2 streakP = p + vec2(0.0, p.x * 0.22 + sin(uTime * 1.4 + p.x * 2.2) * 0.03);
  float streaksFast = evalSnowStreaks(streakP, 5.2, 13.5, 13.5, 2.4, 3.1, 0.70);
  float streaksMid = evalSnowStreaks(streakP, 8.6, 21.0, 18.0, 3.8, 17.4, 0.68);
  float flurries = evalSnowStreaks(p + warp * 0.24, 14.0, 14.0, 8.4, 4.2, 31.8, 0.74);
  float snowSpark = clamp(streaksFast * 0.95 + streaksMid * 0.78 + flurries * 0.65, 0.0, 1.0);
  vec3 streakColor = mix(vec3(0.70, 0.84, 0.96), vec3(1.0), daylight);
  col = mix(col, streakColor, snowSpark * 0.85);

  // Soft radial edge/ribbon-first envelope: thick upper sky during closing, opens upper center during descent
  float opening = clamp(uOpening, 0.0, 1.0);
  float focusY = mix(0.34, 0.56, opening);
  float centerDist = length(vec2((vUv.x - 0.5) * 1.15, (vUv.y - focusY) * 1.35));
  float radialClear = smoothstep(0.18, 0.95, centerDist);
  float upperBias = smoothstep(0.18, 0.85, vUv.y) * mix(0.34, 0.08, opening);
  float ribbonBoost = crestMask * 0.42 + snowSpark * 0.22;

  float partialAlpha =
    intensity * (0.28 + 0.52 * radialClear + upperBias + ribbonBoost + cloudField * 0.22);
  float peakClose = smoothstep(0.84, 0.99, intensity);
  float alpha = clamp(mix(partialAlpha, 1.0, peakClose), 0.0, 1.0);

  gl_FragColor = vec4(col, alpha);
}
`;

/**
 * Full-screen clip-space swirling whiteout snowstorm overlay driven by `whiteout_angels`
 * transition state. Uses a monotonic animation clock so there is zero frame-jump when
 * `worldGeneration` increments behind the blizzard at the `closing -> hold` seam.
 */
export class WhiteoutStormVfx {
  readonly overlayMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  readonly uniforms: {
    uIntensity: { value: number };
    uDaylight: { value: number };
    uOpening: { value: number };
    uTime: { value: number };
    uAspect: { value: number };
  };

  private readonly gfx: GraphicsUtils;
  private readonly prefersReducedMotion: boolean;
  private stormTimeSec = 0;

  constructor(gfx: GraphicsUtils) {
    this.gfx = gfx;
    this.prefersReducedMotion =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
        : false;
    this.uniforms = {
      uIntensity: { value: 0 },
      uDaylight: { value: 0 },
      uOpening: { value: 0 },
      uTime: { value: 0 },
      uAspect: { value: 16 / 9 },
    };

    const geo = new THREE.PlaneGeometry(2, 2);
    geo.name = 'WhiteoutStormOverlayGeo';
    const mat = new THREE.ShaderMaterial({
      name: 'WhiteoutStormOverlayMat',
      uniforms: this.uniforms,
      vertexShader: WHITEOUT_VERTEX_SHADER,
      fragmentShader: WHITEOUT_FRAGMENT_SHADER,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      fog: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    });

    this.overlayMesh = this.gfx.createMesh(geo, mat, 'WhiteoutStormOverlay');
    this.overlayMesh.frustumCulled = false;
    this.overlayMesh.castShadow = false;
    this.overlayMesh.receiveShadow = false;
    this.overlayMesh.renderOrder = 25;
    this.overlayMesh.visible = false;
  }

  /**
   * Hides the overlay only when no whiteout transition is active. Never resets
   * `stormTimeSec` during an active whiteout so world swaps stay completely seamless.
   */
  resetIfInactive(simState?: ReadonlySimState): void {
    const tr = simState?.campaign.transition;
    const stillWhiteout =
      tr !== undefined &&
      tr.theme === 'whiteout_angels' &&
      tr.whiteoutIntensity > 0.001;
    if (!stillWhiteout) {
      this.uniforms.uIntensity.value = 0;
      this.overlayMesh.visible = false;
    }
  }

  sync(simState: ReadonlySimState, frameDtSec: number, aspect: number): void {
    const tr = simState.campaign.transition;
    const intensity =
      tr.theme === 'whiteout_angels' ? clampFinite(tr.whiteoutIntensity, 0, 1, 0) : 0;
    const daylight =
      tr.theme === 'whiteout_angels' ? clampFinite(tr.whiteoutDaylight, 0, 1, 1) : 1;
    const opening =
      tr.theme === 'whiteout_angels' &&
      (tr.phase === 'opening' ||
        tr.phase === 'awaiting_push_off' ||
        tr.phase === 'dismissing' ||
        tr.phase === 'none')
        ? 1
        : 0;

    const safeDt = simState.paused ? 0 : clampFinite(frameDtSec, 0, 0.1, 0);
    if (safeDt > 0) {
      const rate = this.prefersReducedMotion ? 0.2 : 1.0;
      this.stormTimeSec += safeDt * rate;
    }

    this.uniforms.uIntensity.value = intensity;
    this.uniforms.uDaylight.value = daylight;
    this.uniforms.uOpening.value = opening;
    this.uniforms.uTime.value = this.stormTimeSec;
    this.uniforms.uAspect.value = positiveFiniteOr(aspect, 16 / 9);
    this.overlayMesh.visible = intensity > 0.001;
  }

  dispose(): void {
    this.gfx.disposeObject(this.overlayMesh);
  }
}
