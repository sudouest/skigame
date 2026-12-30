import { clamp, clampFinite } from '../core/math';
import type { ReadonlySimState, SurfaceType } from '../sim/contracts';
import {
  createLoopingNoiseBuffer,
  safeDisconnect,
  safeFreq,
  safeGain,
  safeQ,
  safeStop,
  setTargetSafe,
} from './audioMath';
import type {
  AudioBufferSourceNodeLike,
  AudioContextLike,
  AudioOverlayMode,
  BiquadFilterNodeLike,
  GainNodeLike,
} from './types';

const GAIN_EPS = 0.002;
const FREQ_EPS = 5.0;
const Q_EPS = 0.02;
const AUDIO_ACTIVE_CONTACT_THRESH = 0.05;

/**
 * Dual-layer continuous ski surface synthesizer (`ski_glide` + `ski_carve`).
 * Shares one looping snow-noise AudioBufferSourceNode routed into parallel bandpass
 * filter branches — a quieter base snow-scrape (glide) and a louder edge bite (carve/brake) —
 * with zero per-frame heap allocations.
 */
export class SkiSurfaceSynth {
  private source: AudioBufferSourceNodeLike | null = null;
  private glideFilter: BiquadFilterNodeLike | null = null;
  private glideGain: GainNodeLike | null = null;
  private carveFilter: BiquadFilterNodeLike | null = null;
  private carveGain: GainNodeLike | null = null;

  private lastGlideGain = 0;
  private lastGlideFreq = -1;
  private lastGlideQ = -1;
  private lastCarveGain = 0;
  private lastCarveFreq = -1;
  private lastCarveQ = -1;
  private initialized = false;

  init(ctx: AudioContextLike, destination: GainNodeLike): void {
    if (this.initialized) return;

    const noiseBuffer = createLoopingNoiseBuffer(ctx, 2.0, 0x51a7c3, 0.32);

    const source = ctx.createBufferSource();
    source.buffer = noiseBuffer;
    source.loop = true;

    const glideFilter = ctx.createBiquadFilter();
    glideFilter.type = 'bandpass';
    glideFilter.frequency.value = 1100;
    glideFilter.Q.value = 1.65;

    const glideGain = ctx.createGain();
    glideGain.gain.value = 0;

    const carveFilter = ctx.createBiquadFilter();
    carveFilter.type = 'bandpass';
    carveFilter.frequency.value = 1200;
    carveFilter.Q.value = 1.6;

    const carveGain = ctx.createGain();
    carveGain.gain.value = 0;

    source.connect(glideFilter);
    glideFilter.connect(glideGain);
    glideGain.connect(destination);

    source.connect(carveFilter);
    carveFilter.connect(carveGain);
    carveGain.connect(destination);

    source.start(0);

    this.source = source;
    this.glideFilter = glideFilter;
    this.glideGain = glideGain;
    this.carveFilter = carveFilter;
    this.carveGain = carveGain;
    this.lastGlideGain = 0;
    this.lastGlideFreq = 1100;
    this.lastGlideQ = 1.65;
    this.lastCarveGain = 0;
    this.lastCarveFreq = 1200;
    this.lastCarveQ = 1.6;
    this.initialized = true;
  }

  sync(
    simState: ReadonlySimState,
    overlayMode: AudioOverlayMode,
    nowSec: number,
    glideVolumeMul = 1.0,
    carveVolumeMul = 1.0,
  ): void {
    if (!this.initialized || !this.glideGain || !this.glideFilter || !this.carveGain || !this.carveFilter) {
      return;
    }

    const curr = simState.currSkier;
    const speed = Number.isFinite(curr.speed) ? curr.speed : 0;
    const cw = clampFinite(curr.contactWeight, 0, 1, curr.grounded ? 1 : 0);
    const skierEligible =
      simState.skierState === 'skiing' || simState.skierState === 'recovering';
    const active =
      overlayMode === 'playing' &&
      !simState.paused &&
      skierEligible &&
      cw > AUDIO_ACTIVE_CONTACT_THRESH &&
      !curr.walking &&
      speed > 1.0;

    if (!active) {
      const tau = skierEligible ? 0.03 : 0.02;
      if (this.lastGlideGain !== 0) {
        this.lastGlideGain = 0;
        setTargetSafe(this.glideGain.gain, 0, nowSec, tau);
      }
      if (this.lastCarveGain !== 0) {
        this.lastCarveGain = 0;
        setTargetSafe(this.carveGain.gain, 0, nowSec, tau);
      }
      return;
    }

    const surface: SurfaceType = simState.surfaceSample.surfaceType;
    const speedNorm = clamp((speed - 1.0) / 26.0, 0, 1);

    // Layer A: ski_glide (quieter bandpass snow-scrape matching ski_carve's surface timbre)
    let glideFreq = 980 + speedNorm * 1150;
    let glideQ = 1.65;
    let glideSurfaceScale = 1.0;
    if (surface === 'powder') {
      glideFreq = 660 + speedNorm * 760;
      glideQ = 1.1;
      glideSurfaceScale = 0.88;
    } else if (surface === 'ice') {
      glideFreq = 1520 + speedNorm * 1850;
      glideQ = 2.85;
      glideSurfaceScale = 1.15;
    } else if (surface === 'rock') {
      glideFreq = 1360 + speedNorm * 1650;
      glideQ = 3.05;
      glideSurfaceScale = 1.18;
    }

    const targetGlideGain = safeGain(
      (0.00525 + 0.02975 * Math.pow(speedNorm, 0.82)) *
        glideSurfaceScale *
        cw *
        Math.max(0, glideVolumeMul),
    );
    const targetGlideFreq = safeFreq(glideFreq, 7000);
    const targetGlideQ = safeQ(glideQ);

    if (Math.abs(targetGlideGain - this.lastGlideGain) > GAIN_EPS) {
      this.lastGlideGain = targetGlideGain;
      setTargetSafe(this.glideGain.gain, targetGlideGain, nowSec, 0.035);
    }
    if (Math.abs(targetGlideFreq - this.lastGlideFreq) > FREQ_EPS) {
      this.lastGlideFreq = targetGlideFreq;
      setTargetSafe(this.glideFilter.frequency, targetGlideFreq, nowSec, 0.04);
    }
    if (Math.abs(targetGlideQ - this.lastGlideQ) > Q_EPS) {
      this.lastGlideQ = targetGlideQ;
      setTargetSafe(this.glideFilter.Q, targetGlideQ, nowSec, 0.04);
    }

    // Layer B: ski_carve (bandpass edge spray / snowplow hiss)
    const carveAngle = Number.isFinite(curr.carveAngleRad) ? Math.abs(curr.carveAngleRad) : 0;
    const brakeAmt = Number.isFinite(curr.brakeAmount) ? clamp(curr.brakeAmount, 0, 1) : 0;
    const intensity = speed * (carveAngle + brakeAmt * 0.8);

    if (speed > 2.2 && intensity > 0.6) {
      const carveNorm = clamp((intensity - 0.6) / 14.0, 0, 1);
      let carveFreq = 980 + carveNorm * 1450;
      let carveQ = 1.65;
      let carveSurfaceScale = 1.0;
      if (surface === 'powder') {
        carveFreq = 660 + carveNorm * 920;
        carveQ = 1.1;
        carveSurfaceScale = 0.88;
      } else if (surface === 'ice') {
        carveFreq = 1520 + carveNorm * 2250;
        carveQ = 2.85;
        carveSurfaceScale = 1.15;
      } else if (surface === 'rock') {
        carveFreq = 1360 + carveNorm * 2050;
        carveQ = 3.05;
        carveSurfaceScale = 1.18;
      }

      const targetCarveGain = safeGain(
        (0.0105 + 0.1085 * Math.pow(carveNorm, 0.82)) *
          carveSurfaceScale *
          cw *
          Math.max(0, carveVolumeMul),
      );
      const targetCarveFreq = safeFreq(carveFreq, 7000);
      const targetCarveQ = safeQ(carveQ);

      if (Math.abs(targetCarveGain - this.lastCarveGain) > GAIN_EPS) {
        this.lastCarveGain = targetCarveGain;
        setTargetSafe(this.carveGain.gain, targetCarveGain, nowSec, 0.025);
      }
      if (Math.abs(targetCarveFreq - this.lastCarveFreq) > FREQ_EPS) {
        this.lastCarveFreq = targetCarveFreq;
        setTargetSafe(this.carveFilter.frequency, targetCarveFreq, nowSec, 0.03);
      }
      if (Math.abs(targetCarveQ - this.lastCarveQ) > Q_EPS) {
        this.lastCarveQ = targetCarveQ;
        setTargetSafe(this.carveFilter.Q, targetCarveQ, nowSec, 0.03);
      }
    } else if (this.lastCarveGain !== 0) {
      this.lastCarveGain = 0;
      setTargetSafe(this.carveGain.gain, 0, nowSec, 0.03);
    }
  }

  silence(nowSec: number): void {
    if (!this.initialized || !this.glideGain || !this.carveGain) return;
    if (this.lastGlideGain !== 0) {
      this.lastGlideGain = 0;
      setTargetSafe(this.glideGain.gain, 0, nowSec, 0.02);
    }
    if (this.lastCarveGain !== 0) {
      this.lastCarveGain = 0;
      setTargetSafe(this.carveGain.gain, 0, nowSec, 0.02);
    }
  }

  dispose(): void {
    if (!this.initialized) return;
    this.initialized = false;
    safeStop(this.source);
    safeDisconnect(this.source);
    safeDisconnect(this.glideFilter);
    safeDisconnect(this.glideGain);
    safeDisconnect(this.carveFilter);
    safeDisconnect(this.carveGain);
    this.source = null;
    this.glideFilter = null;
    this.glideGain = null;
    this.carveFilter = null;
    this.carveGain = null;
  }
}
