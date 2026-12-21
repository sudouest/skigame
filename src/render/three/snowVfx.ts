import * as THREE from 'three';
import { getStageDef, STAGE_SUNNY_BLUE } from '../../content/stages';
import { clamp, lerp, smootherstep } from '../../core/math';
import { SeededRng } from '../../core/rng';
import type { ReadonlySimState } from '../../sim/contracts';
import type { GraphicsUtils } from './graphicsUtils';
import type { SharedLightingUniforms } from './toonMaterials';

export const MAX_SNOW_PARTICLES = 420;
const BOX_W = 36;
const BOX_H = 18;
const BOX_D = 36;
const MIN_FOG_DISTANCE_M = 65;

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _upAxis = new THREE.Vector3(0, 1, 0);
const _streakUp = new THREE.Vector3();
const _camForward = new THREE.Vector3();
const _stageFog = new THREE.Color();
const _stageSky = new THREE.Color();
const _stageSkyTop = new THREE.Color();
const _stageShadowSnow = new THREE.Color();
const _stageCliff = new THREE.Color();
const _stageSun = new THREE.Color();
const _stageAmbient = new THREE.Color();
const _stormFogTint = new THREE.Color('#9db4c8');
const _stormSkyTint = new THREE.Color('#647b94');
const _stormSkyTopTint = new THREE.Color('#354861');
const _stormShadowSnowTint = new THREE.Color('#7a95b3');
const _whiteoutFog = new THREE.Color('#e6f2fa');
const _whiteoutSky = new THREE.Color('#eef6fc');
const _whiteoutSkyTop = new THREE.Color('#cce2f3');
const _whiteoutShadowSnow = new THREE.Color('#b6d0e6');
const _whiteoutSun = new THREE.Color('#f9fcff');
const _whiteoutAmbient = new THREE.Color('#d6e9f7');
const _whiteoutNightFog = new THREE.Color('#1c3a60');
const _whiteoutNightSky = new THREE.Color('#20416a');
const _whiteoutNightSkyTop = new THREE.Color('#0e2444');
const _whiteoutNightShadowSnow = new THREE.Color('#2d4c75');
const _whiteoutNightSun = new THREE.Color('#9ac0e8');
const _whiteoutNightAmbient = new THREE.Color('#2b4a73');
const _whiteoutMixFog = new THREE.Color();
const _whiteoutMixSky = new THREE.Color();
const _whiteoutMixSkyTop = new THREE.Color();
const _whiteoutMixShadow = new THREE.Color();
const _whiteoutMixSun = new THREE.Color();
const _whiteoutMixAmbient = new THREE.Color();
const _snowDayColor = new THREE.Color('#ffffff');
const _snowNightColor = new THREE.Color('#86add6');
const _biomeTarget = new THREE.Color();

interface NightSkyWaypoint {
  readonly progress: number;
  readonly fog: THREE.Color;
  readonly skyBottom: THREE.Color;
  readonly skyTop: THREE.Color;
  readonly shadowSnow: THREE.Color;
  readonly sun: THREE.Color;
  readonly ambient: THREE.Color;
}

// 5-panel storybook folk-tale day -> violet twilight -> starry midnight progression (Concept Art Image 2)
const NIGHT_SKY_WAYPOINTS: readonly NightSkyWaypoint[] = [
  {
    progress: 0.22,
    fog: new THREE.Color('#bcc0dc'),
    skyBottom: new THREE.Color('#a99ac7'),
    skyTop: new THREE.Color('#5a84aa'),
    shadowSnow: new THREE.Color('#98a4cc'),
    sun: new THREE.Color('#f4e5e8'),
    ambient: new THREE.Color('#8ea1c9'),
  },
  {
    progress: 0.44,
    fog: new THREE.Color('#8e8db9'),
    skyBottom: new THREE.Color('#9286bf'),
    skyTop: new THREE.Color('#384c80'),
    shadowSnow: new THREE.Color('#7c82b4'),
    sun: new THREE.Color('#d6cff0'),
    ambient: new THREE.Color('#737db0'),
  },
  {
    progress: 0.68,
    fog: new THREE.Color('#3a628e'),
    skyBottom: new THREE.Color('#4474a6'),
    skyTop: new THREE.Color('#193c70'),
    shadowSnow: new THREE.Color('#5477a6'),
    sun: new THREE.Color('#b7d4f2'),
    ambient: new THREE.Color('#52729e'),
  },
  {
    progress: 0.85,
    fog: new THREE.Color('#1d3f66'),
    skyBottom: new THREE.Color('#204a76'),
    skyTop: new THREE.Color('#0d274a'),
    shadowSnow: new THREE.Color('#446590'),
    sun: new THREE.Color('#a8caee'),
    ambient: new THREE.Color('#44638c'),
  },
  {
    progress: 1.0,
    fog: new THREE.Color('#183559'),
    skyBottom: new THREE.Color('#16365e'),
    skyTop: new THREE.Color('#081936'),
    shadowSnow: new THREE.Color('#3b5982'),
    sun: new THREE.Color('#9fc4eb'),
    ambient: new THREE.Color('#3c5a82'),
  },
];

function applyDayToNightProgression(sunsetP: number): void {
  const p = clamp(sunsetP, 0, 1);
  if (p <= NIGHT_SKY_WAYPOINTS[0]!.progress) {
    const first = NIGHT_SKY_WAYPOINTS[0]!;
    const u = p / first.progress;
    _stageFog.lerp(first.fog, u);
    _stageSky.lerp(first.skyBottom, u);
    _stageSkyTop.lerp(first.skyTop, u);
    _stageShadowSnow.lerp(first.shadowSnow, u);
    _stageSun.lerp(first.sun, u);
    _stageAmbient.lerp(first.ambient, u);
    return;
  }

  for (let i = 1; i < NIGHT_SKY_WAYPOINTS.length; i++) {
    const prev = NIGHT_SKY_WAYPOINTS[i - 1]!;
    const next = NIGHT_SKY_WAYPOINTS[i]!;
    if (p <= next.progress || i === NIGHT_SKY_WAYPOINTS.length - 1) {
      const span = Math.max(1e-4, next.progress - prev.progress);
      const u = clamp((p - prev.progress) / span, 0, 1);
      _stageFog.copy(prev.fog).lerp(next.fog, u);
      _stageSky.copy(prev.skyBottom).lerp(next.skyBottom, u);
      _stageSkyTop.copy(prev.skyTop).lerp(next.skyTop, u);
      _stageShadowSnow.copy(prev.shadowSnow).lerp(next.shadowSnow, u);
      _stageSun.copy(prev.sun).lerp(next.sun, u);
      _stageAmbient.copy(prev.ambient).lerp(next.ambient, u);
      return;
    }
  }
}

function wrapModulo(val: number, span: number): number {
  const half = span * 0.5;
  return ((((val + half) % span) + span) % span) - half;
}

/**
 * Camera-local wrapping snow-streak volume (up to 420 instanced elongated quads) paired with
 * `FogExp2` (clamped >= 65m) and shared `uBiomeTint` / `uBlizzardDim` atmospheric sync.
 * Zero per-frame heap allocations inside `sync()`.
 */
export class SnowVfx {
  readonly instancedMesh: THREE.InstancedMesh;
  readonly fog: THREE.FogExp2;
  readonly skyBottomColor: THREE.Color;
  readonly skyTopColor: THREE.Color;

  private readonly px = new Float32Array(MAX_SNOW_PARTICLES);
  private readonly py = new Float32Array(MAX_SNOW_PARTICLES);
  private readonly pz = new Float32Array(MAX_SNOW_PARTICLES);
  private readonly fallSpeed = new Float32Array(MAX_SNOW_PARTICLES);
  private readonly sizeScale = new Float32Array(MAX_SNOW_PARTICLES);
  private snapNextSync = true;

  private readonly gfx: GraphicsUtils;
  private readonly sharedUniforms: SharedLightingUniforms;
  private readonly scene: THREE.Scene;
  private readonly dirLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly backgroundColor: THREE.Color;
  private readonly snowMat: THREE.MeshBasicMaterial;

  constructor(
    gfx: GraphicsUtils,
    scene: THREE.Scene,
    dirLight: THREE.DirectionalLight,
    hemiLight: THREE.HemisphereLight,
    sharedUniforms: SharedLightingUniforms,
  ) {
    this.gfx = gfx;
    this.scene = scene;
    this.dirLight = dirLight;
    this.hemiLight = hemiLight;
    this.sharedUniforms = sharedUniforms;

    this.backgroundColor = new THREE.Color(STAGE_SUNNY_BLUE.palette.skyBottom);
    this.skyBottomColor = this.backgroundColor;
    this.skyTopColor = this.sharedUniforms.uSkyTopColor.value;
    this.scene.background = this.backgroundColor;

    this.fog = new THREE.FogExp2(STAGE_SUNNY_BLUE.palette.fogColor, 0.006);
    this.scene.fog = this.fog;

    const quadGeo = new THREE.PlaneGeometry(0.08, 0.42);
    quadGeo.name = 'SnowStreakQuadGeo';
    gfx.markAsCache(quadGeo, 'SnowStreakQuadGeo');

    this.snowMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.snowMat.name = 'SnowStreakMaterial';
    gfx.markAsCache(this.snowMat, 'SnowStreakMaterial');

    this.instancedMesh = gfx.createInstancedMesh(
      quadGeo,
      this.snowMat,
      MAX_SNOW_PARTICLES,
      'SnowVfxStreaks',
    );
    this.instancedMesh.frustumCulled = false;
    this.instancedMesh.count = 0;
    this.scene.add(this.instancedMesh);

    const rng = new SeededRng(42019);
    for (let i = 0; i < MAX_SNOW_PARTICLES; i++) {
      this.px[i] = rng.nextRange(-BOX_W * 0.5, BOX_W * 0.5);
      this.py[i] = rng.nextRange(-BOX_H * 0.5, BOX_H * 0.5);
      this.pz[i] = rng.nextRange(-BOX_D * 0.5, BOX_D * 0.5);
      this.fallSpeed[i] = rng.nextRange(5.5, 10.5);
      this.sizeScale[i] = rng.nextRange(0.7, 1.4);
    }
  }

  reset(): void {
    this.snapNextSync = true;
  }

  /**
   * Keeps camera-local snow particle offsets continuous on floating-origin rebases.
   */
  handleWorldRebased(_deltaX: number, _deltaY: number, _deltaZ: number): void {
    // Particles are stored in camera-relative offsets, so rebasing camera.position is seamless.
  }

  sync(
    simState: ReadonlySimState,
    camera: THREE.Camera,
    frameDtSec: number,
  ): void {
    const dt = Math.min(0.1, Math.max(0, frameDtSec));
    const snap = this.snapNextSync;
    if (!snap && dt <= 0) {
      return;
    }
    this.snapNextSync = false;

    const weather = simState.activeWeather;
    const stageDef = getStageDef(simState.activeStageId) ?? STAGE_SUNNY_BLUE;
    const palette = stageDef.palette;
    const blizzardDim = clamp(weather.blizzardDim, 0, 1);
    const lerpAlpha = snap ? 1 : 1 - Math.exp(-9.5 * dt);

    // 1. Update shared biome + blizzard dimming uniforms & FogExp2 (clamped >= 65m)
    _biomeTarget.set(palette.biomeTint);
    this.sharedUniforms.uBiomeTint.value.lerp(_biomeTarget, lerpAlpha);
    this.sharedUniforms.uBlizzardDim.value = blizzardDim;

    const clampedFogDist = Math.max(MIN_FOG_DISTANCE_M, weather.fogDistanceM);
    const tr = simState.campaign.transition;
    const whiteout =
      tr.theme === 'whiteout_angels' ? clamp(tr.whiteoutIntensity, 0, 1) : 0;
    const whiteoutDaylight =
      tr.theme === 'whiteout_angels' ? clamp(tr.whiteoutDaylight, 0, 1) : 1;
    const whiteoutCurve = smootherstep(0, 1, whiteout);
    const fogCurve = whiteout > 0.001 ? Math.pow(whiteout, 1.6) : 0;
    const effectiveFogDist =
      whiteout > 0.001 ? lerp(clampedFogDist, 10.0, fogCurve) : clampedFogDist;
    const targetDensity = 1.6 / effectiveFogDist;
    const fogAlpha = snap ? 1 : 1 - Math.exp(-(whiteout > 0.001 ? 14 : 6) * dt);
    this.fog.density += (targetDensity - this.fog.density) * fogAlpha;

    _stageFog.set(palette.fogColor);
    _stageSky.set(palette.skyBottom);
    _stageSkyTop.set(palette.skyTop);
    _stageShadowSnow.set(palette.shadowSnowTint);
    _stageCliff.set(palette.cliffColor);
    _stageSun.set(palette.sunColor);
    _stageAmbient.set(palette.ambientColor);

    const sunsetP = clamp(simState.sunsetProgress ?? 0, 0, 1);
    this.sharedUniforms.uNightProgress.value = sunsetP;
    if (sunsetP > 0.001) {
      applyDayToNightProgression(sunsetP);
    }

    if (blizzardDim > 0.001) {
      const dayWeight = 1 - sunsetP * 0.42;
      _stageFog.lerp(_stormFogTint, blizzardDim * 0.65 * dayWeight);
      _stageSky.lerp(_stormSkyTint, blizzardDim * 0.7 * dayWeight);
      _stageSkyTop.lerp(_stormSkyTopTint, blizzardDim * 0.72 * dayWeight);
      _stageShadowSnow.lerp(_stormShadowSnowTint, blizzardDim * 0.45);
    }

    if (whiteout > 0.001) {
      _whiteoutMixFog.copy(_whiteoutNightFog).lerp(_whiteoutFog, whiteoutDaylight);
      _whiteoutMixSky.copy(_whiteoutNightSky).lerp(_whiteoutSky, whiteoutDaylight);
      _whiteoutMixSkyTop.copy(_whiteoutNightSkyTop).lerp(_whiteoutSkyTop, whiteoutDaylight);
      _whiteoutMixShadow.copy(_whiteoutNightShadowSnow).lerp(_whiteoutShadowSnow, whiteoutDaylight);
      _whiteoutMixSun.copy(_whiteoutNightSun).lerp(_whiteoutSun, whiteoutDaylight);
      _whiteoutMixAmbient.copy(_whiteoutNightAmbient).lerp(_whiteoutAmbient, whiteoutDaylight);

      _stageFog.lerp(_whiteoutMixFog, whiteoutCurve);
      _stageSky.lerp(_whiteoutMixSky, whiteoutCurve);
      _stageSkyTop.lerp(_whiteoutMixSkyTop, whiteoutCurve);
      _stageShadowSnow.lerp(_whiteoutMixShadow, whiteoutCurve);
      _stageSun.lerp(_whiteoutMixSun, whiteoutCurve);
      _stageAmbient.lerp(_whiteoutMixAmbient, whiteoutCurve);
    }

    const colorAlpha = snap ? 1 : whiteout > 0.001 ? 1 - Math.exp(-16 * dt) : lerpAlpha;
    this.fog.color.lerp(_stageFog, colorAlpha);
    this.backgroundColor.lerp(_stageSky, colorAlpha);
    this.sharedUniforms.uSkyTopColor.value.lerp(_stageSkyTop, colorAlpha);
    this.sharedUniforms.uShadowSnowTint.value.lerp(_stageShadowSnow, colorAlpha);
    this.sharedUniforms.uCliffColor.value.lerp(_stageCliff, lerpAlpha);

    const baseDirIntensity = 1.15 * (1 - blizzardDim * 0.32) * (1 - sunsetP * 0.24);
    const baseHemiIntensity = 0.85 * (1 - blizzardDim * 0.25) * (1 - sunsetP * 0.18);
    const whiteoutDirTarget = lerp(0.86, 1.05, whiteoutDaylight);
    const whiteoutHemiTarget = lerp(0.68, 1.12, whiteoutDaylight);
    this.dirLight.color.lerp(_stageSun, colorAlpha);
    this.dirLight.intensity = lerp(baseDirIntensity, whiteoutDirTarget, whiteoutCurve);
    this.hemiLight.color.lerp(_stageSky, colorAlpha);
    this.hemiLight.groundColor.lerp(_stageAmbient, colorAlpha);
    this.hemiLight.intensity = lerp(baseHemiIntensity, whiteoutHemiTarget, whiteoutCurve);

    const nightSnowFactor = clamp(lerp(sunsetP, 1 - whiteoutDaylight, whiteoutCurve), 0, 1);
    this.snowMat.color.copy(_snowDayColor).lerp(_snowNightColor, nightSnowFactor);

    // 2. Update camera-local snow-streak particles
    const targetCount = Math.min(
      MAX_SNOW_PARTICLES,
      Math.max(0, Math.round(weather.snowParticleCount + 300 * whiteout)),
    );
    if (targetCount <= 0) {
      this.instancedMesh.count = 0;
      return;
    }

    const windX = weather.windLateral - 16.5 * whiteout;
    camera.updateMatrixWorld();
    camera.getWorldDirection(_camForward);
    const camX = camera.position.x + _camForward.x * 11;
    const camY = camera.position.y + _camForward.y * 11;
    const camZ = camera.position.z + _camForward.z * 11;

    const stretch = 1 + clamp(Math.abs(windX) * 0.14 + blizzardDim * 0.8 + whiteout * 1.1, 0, 2.8);
    const fallMult = 1 + whiteout * 0.55;
    _streakUp.set(windX * 0.08, -1, 0).normalize();
    _quat.setFromUnitVectors(_upAxis, _streakUp);

    for (let i = 0; i < targetCount; i++) {
      let lx = this.px[i]! + windX * dt;
      let ly = this.py[i]! - this.fallSpeed[i]! * fallMult * dt;
      let lz = this.pz[i]!;

      lx = wrapModulo(lx, BOX_W);
      ly = wrapModulo(ly, BOX_H);
      lz = wrapModulo(lz, BOX_D);

      this.px[i] = lx;
      this.py[i] = ly;
      this.pz[i] = lz;

      _pos.set(camX + lx, camY + ly, camZ + lz);
      const s = this.sizeScale[i]!;
      _scale.set(s, s * stretch, 1);
      _mat4.compose(_pos, _quat, _scale);
      this.instancedMesh.setMatrixAt(i, _mat4);
    }

    this.instancedMesh.count = targetCount;
    this.instancedMesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.gfx.disposeObject(this.instancedMesh);
  }
}
