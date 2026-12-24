import * as THREE from 'three';
import { getStageDef, STAGE_SUNNY_BLUE } from '../../content/stages';
import { clamp, clampFinite, finiteOr, lerp, smootherstep } from '../../core/math';
import type { ReadonlySimState } from '../../sim/contracts';
import type { SharedLightingUniforms } from './toonMaterials';

const MIN_FOG_DISTANCE_M = 65;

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
const _whiteoutMix = new THREE.Color();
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

function makeWaypoint(
  progress: number,
  fog: string,
  skyBottom: string,
  skyTop: string,
  shadowSnow: string,
  sun: string,
  ambient: string,
): NightSkyWaypoint {
  return {
    progress,
    fog: new THREE.Color(fog),
    skyBottom: new THREE.Color(skyBottom),
    skyTop: new THREE.Color(skyTop),
    shadowSnow: new THREE.Color(shadowSnow),
    sun: new THREE.Color(sun),
    ambient: new THREE.Color(ambient),
  };
}

// 5-panel storybook folk-tale day -> violet twilight -> starry midnight progression
const NIGHT_SKY_WAYPOINTS: readonly NightSkyWaypoint[] = [
  makeWaypoint(0.22, '#bcc0dc', '#a99ac7', '#5a84aa', '#98a4cc', '#f4e5e8', '#8ea1c9'),
  makeWaypoint(0.44, '#8e8db9', '#9286bf', '#384c80', '#7c82b4', '#d6cff0', '#737db0'),
  makeWaypoint(0.68, '#3a628e', '#4474a6', '#193c70', '#5477a6', '#b7d4f2', '#52729e'),
  makeWaypoint(0.85, '#1d3f66', '#204a76', '#0d274a', '#446590', '#a8caee', '#44638c'),
  makeWaypoint(1.0, '#183559', '#16365e', '#081936', '#3b5982', '#9fc4eb', '#3c5a82'),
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
      const u = clamp((p - prev.progress) / Math.max(1e-4, next.progress - prev.progress), 0, 1);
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

/** Manages scene `FogExp2` (>= 65 m), day-to-night sky progression, blizzard/whiteout grading, lights & shared uniforms. */
export class AtmosphereLighting {
  readonly fog: THREE.FogExp2;
  readonly skyBottomColor: THREE.Color;
  readonly skyTopColor: THREE.Color;
  readonly snowTintColor = new THREE.Color('#ffffff');

  blizzardDim = 0;
  whiteout = 0;
  sunsetP = 0;

  private readonly dirLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sharedUniforms: SharedLightingUniforms;

  constructor(
    scene: THREE.Scene,
    dirLight: THREE.DirectionalLight,
    hemiLight: THREE.HemisphereLight,
    sharedUniforms: SharedLightingUniforms,
  ) {
    this.dirLight = dirLight;
    this.hemiLight = hemiLight;
    this.sharedUniforms = sharedUniforms;

    this.skyBottomColor = new THREE.Color(STAGE_SUNNY_BLUE.palette.skyBottom);
    this.skyTopColor = this.sharedUniforms.uSkyTopColor.value;
    scene.background = this.skyBottomColor;

    this.fog = new THREE.FogExp2(STAGE_SUNNY_BLUE.palette.fogColor, 0.006);
    scene.fog = this.fog;
  }

  sync(simState: ReadonlySimState, dt: number, snap: boolean): void {
    const weather = simState.activeWeather;
    const palette = (getStageDef(simState.activeStageId) ?? STAGE_SUNNY_BLUE).palette;
    const blizzardDim = clampFinite(weather.blizzardDim, 0, 1, 0);
    const lerpAlpha = snap ? 1 : 1 - Math.exp(-9.5 * dt);

    this.sharedUniforms.uBiomeTint.value.lerp(_biomeTarget.set(palette.biomeTint), lerpAlpha);
    this.sharedUniforms.uBlizzardDim.value = blizzardDim;

    const clampedFogDist = Math.max(MIN_FOG_DISTANCE_M, finiteOr(weather.fogDistanceM, 180));
    const tr = simState.campaign.transition;
    const whiteout = tr.theme === 'whiteout_angels' ? clampFinite(tr.whiteoutIntensity, 0, 1, 0) : 0;
    const whiteoutDaylight = tr.theme === 'whiteout_angels' ? clampFinite(tr.whiteoutDaylight, 0, 1, 1) : 1;
    const whiteoutCurve = smootherstep(0, 1, whiteout);
    const effectiveFogDist = whiteout > 0.001 ? lerp(clampedFogDist, 10.0, Math.pow(whiteout, 1.6)) : clampedFogDist;
    const fogAlpha = snap ? 1 : 1 - Math.exp(-(whiteout > 0.001 ? 14 : 6) * dt);
    this.fog.density += (1.6 / effectiveFogDist - this.fog.density) * fogAlpha;

    _stageFog.set(palette.fogColor);
    _stageSky.set(palette.skyBottom);
    _stageSkyTop.set(palette.skyTop);
    _stageShadowSnow.set(palette.shadowSnowTint);
    _stageCliff.set(palette.cliffColor);
    _stageSun.set(palette.sunColor);
    _stageAmbient.set(palette.ambientColor);

    const sunsetP = clampFinite(simState.sunsetProgress, 0, 1, 0);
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
      _stageFog.lerp(_whiteoutMix.copy(_whiteoutNightFog).lerp(_whiteoutFog, whiteoutDaylight), whiteoutCurve);
      _stageSky.lerp(_whiteoutMix.copy(_whiteoutNightSky).lerp(_whiteoutSky, whiteoutDaylight), whiteoutCurve);
      _stageSkyTop.lerp(_whiteoutMix.copy(_whiteoutNightSkyTop).lerp(_whiteoutSkyTop, whiteoutDaylight), whiteoutCurve);
      _stageShadowSnow.lerp(_whiteoutMix.copy(_whiteoutNightShadowSnow).lerp(_whiteoutShadowSnow, whiteoutDaylight), whiteoutCurve);
      _stageSun.lerp(_whiteoutMix.copy(_whiteoutNightSun).lerp(_whiteoutSun, whiteoutDaylight), whiteoutCurve);
      _stageAmbient.lerp(_whiteoutMix.copy(_whiteoutNightAmbient).lerp(_whiteoutAmbient, whiteoutDaylight), whiteoutCurve);
    }

    const colorAlpha = snap ? 1 : whiteout > 0.001 ? 1 - Math.exp(-16 * dt) : lerpAlpha;
    this.fog.color.lerp(_stageFog, colorAlpha);
    this.skyBottomColor.lerp(_stageSky, colorAlpha);
    this.sharedUniforms.uSkyTopColor.value.lerp(_stageSkyTop, colorAlpha);
    this.sharedUniforms.uShadowSnowTint.value.lerp(_stageShadowSnow, colorAlpha);
    this.sharedUniforms.uCliffColor.value.lerp(_stageCliff, lerpAlpha);

    const baseDir = 1.15 * (1 - blizzardDim * 0.32) * (1 - sunsetP * 0.24);
    const baseHemi = 0.85 * (1 - blizzardDim * 0.25) * (1 - sunsetP * 0.18);
    this.dirLight.color.lerp(_stageSun, colorAlpha);
    this.dirLight.intensity = lerp(baseDir, lerp(0.86, 1.05, whiteoutDaylight), whiteoutCurve);
    this.hemiLight.color.lerp(_stageSky, colorAlpha);
    this.hemiLight.groundColor.lerp(_stageAmbient, colorAlpha);
    this.hemiLight.intensity = lerp(baseHemi, lerp(0.68, 1.12, whiteoutDaylight), whiteoutCurve);

    this.snowTintColor
      .copy(_snowDayColor)
      .lerp(_snowNightColor, clamp(lerp(sunsetP, 1 - whiteoutDaylight, whiteoutCurve), 0, 1));
    this.blizzardDim = blizzardDim;
    this.whiteout = whiteout;
    this.sunsetP = sunsetP;
  }
}
