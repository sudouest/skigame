import { smoothstep } from '../core/math';
import type { ReadonlySimState } from '../sim/contracts';
import {
  createLoopingNoiseBuffer,
  safeDisconnect,
  safeFreq,
  safeGain,
  safeStop,
  setTargetSafe,
} from './audioMath';
import type {
  AudioBufferSourceNodeLike,
  AudioContextLike,
  AudioOverlayMode,
  BiquadFilterNodeLike,
  GainNodeLike,
  OscillatorNodeLike,
} from './types';

const GAIN_EPS = 0.002;
const FREQ_EPS = 0.15;
const FILTER_EPS = 4.0;
const HELI_PARAM_TAU_SEC = 0.05;
const FULL_GAIN_DIST_M = 18.0;
const ROLLOFF_END_DIST_M = 75.0;

/**
 * Continuous rescue-helicopter rotor & turbine synthesizer (`heli_rotor`).
 * Persistent blade-slap LFO + lowpass-filtered noise + warm turbine hum into `heliBusGain`.
 * Uses camera-relative distance (`heliPos - currCameraPos`) for 100% rebase invariance and
 * explicit phase envelopes (`approach` fade-in, `hoist`/`transit`/`dropoff` load shift, `depart` fade-out).
 */
export class HeliRotorSynth {
  private noiseSource: AudioBufferSourceNodeLike | null = null;
  private rotorFilter: BiquadFilterNodeLike | null = null;
  private rotorChopGain: GainNodeLike | null = null;
  private bladeLfo: OscillatorNodeLike | null = null;
  private bladeLfoDepth: GainNodeLike | null = null;

  private turbineOsc: OscillatorNodeLike | null = null;
  private turbineFilter: BiquadFilterNodeLike | null = null;
  private turbineGain: GainNodeLike | null = null;

  private outputGain: GainNodeLike | null = null;

  private lastOutputGain = 0;
  private lastRotorFreq = -1;
  private lastLfoFreq = -1;
  private lastTurbineFreq = -1;
  private initialized = false;

  init(ctx: AudioContextLike, destination: GainNodeLike): void {
    if (this.initialized) return;

    const outputGain = ctx.createGain();
    outputGain.gain.value = 0;
    outputGain.connect(destination);

    // Layer A: Blade-slap rhythmic lowpass noise chop
    const noiseBuffer = createLoopingNoiseBuffer(ctx, 2.0, 0x7e11c0, 0.65);
    const noiseSource = ctx.createBufferSource();
    noiseSource.buffer = noiseBuffer;
    noiseSource.loop = true;

    const rotorFilter = ctx.createBiquadFilter();
    rotorFilter.type = 'lowpass';
    rotorFilter.frequency.value = 280;
    rotorFilter.Q.value = 1.4;

    const rotorChopGain = ctx.createGain();
    rotorChopGain.gain.value = 0.58;

    const bladeLfo = ctx.createOscillator();
    bladeLfo.type = 'sine';
    bladeLfo.frequency.value = 12.5;

    const bladeLfoDepth = ctx.createGain();
    bladeLfoDepth.gain.value = 0.42;

    noiseSource.connect(rotorFilter);
    rotorFilter.connect(rotorChopGain);
    rotorChopGain.connect(outputGain);

    bladeLfo.connect(bladeLfoDepth);
    bladeLfoDepth.connect(rotorChopGain.gain);

    // Layer B: Warm soft turbine hum
    const turbineOsc = ctx.createOscillator();
    turbineOsc.type = 'triangle';
    turbineOsc.frequency.value = 108;

    const turbineFilter = ctx.createBiquadFilter();
    turbineFilter.type = 'lowpass';
    turbineFilter.frequency.value = 340;
    turbineFilter.Q.value = 0.8;

    const turbineGain = ctx.createGain();
    turbineGain.gain.value = 0.16;

    turbineOsc.connect(turbineFilter);
    turbineFilter.connect(turbineGain);
    turbineGain.connect(outputGain);

    noiseSource.start(0);
    bladeLfo.start(0);
    turbineOsc.start(0);

    this.noiseSource = noiseSource;
    this.rotorFilter = rotorFilter;
    this.rotorChopGain = rotorChopGain;
    this.bladeLfo = bladeLfo;
    this.bladeLfoDepth = bladeLfoDepth;
    this.turbineOsc = turbineOsc;
    this.turbineFilter = turbineFilter;
    this.turbineGain = turbineGain;
    this.outputGain = outputGain;

    this.lastOutputGain = 0;
    this.lastRotorFreq = 280;
    this.lastLfoFreq = 12.5;
    this.lastTurbineFreq = 108;
    this.initialized = true;
  }

  sync(
    simState: ReadonlySimState,
    overlayMode: AudioOverlayMode,
    nowSec: number,
    volumeMul = 1.0,
  ): void {
    if (!this.initialized || !this.outputGain || !this.rotorFilter || !this.bladeLfo || !this.turbineOsc) {
      return;
    }

    const airlift = simState.airlift;
    const active = overlayMode === 'playing' && !simState.paused && airlift.active && airlift.phase !== 'none';
    if (!active) {
      if (this.lastOutputGain !== 0) {
        this.lastOutputGain = 0;
        setTargetSafe(this.outputGain.gain, 0, nowSec, HELI_PARAM_TAU_SEC);
      }
      return;
    }

    // Rebase-invariant camera-relative distance
    const cam = simState.currCamera;
    const dx = airlift.heliX - cam.posX;
    const dy = airlift.heliY - cam.posY;
    const dz = airlift.heliZ - cam.posZ;
    const distM = Number.isFinite(dx) && Number.isFinite(dy) && Number.isFinite(dz)
      ? Math.hypot(dx, dy, dz)
      : ROLLOFF_END_DIST_M;

    const distFactor =
      distM <= FULL_GAIN_DIST_M
        ? 1.0
        : 1.0 - smoothstep(FULL_GAIN_DIST_M, ROLLOFF_END_DIST_M, distM);

    const p = Number.isFinite(airlift.phaseProgress) ? airlift.phaseProgress : 0;
    let phaseEnv = 0;
    let loadShift = 0;
    switch (airlift.phase) {
      case 'approach':
        phaseEnv = smoothstep(0.0, 0.15, p);
        loadShift = 0.25;
        break;
      case 'hoist':
        phaseEnv = 1.0;
        loadShift = 1.0;
        break;
      case 'transit':
        phaseEnv = 1.0;
        loadShift = 0.85;
        break;
      case 'dropoff':
        phaseEnv = 1.0;
        loadShift = 0.6;
        break;
      case 'depart':
        phaseEnv = 1.0 - smoothstep(0.0, 1.0, p);
        loadShift = 0.35 * phaseEnv;
        break;
    }

    const targetGain = safeGain(0.4 * distFactor * phaseEnv * Math.max(0, volumeMul));
    const targetRotorFreq = safeFreq(210 + 190 * distFactor + 55 * loadShift, 1400);
    const targetLfoFreq = Math.max(4, Math.min(28, 12.2 + 2.4 * loadShift));
    const targetTurbineFreq = safeFreq(104 + 18 * loadShift, 400);

    if (Math.abs(targetGain - this.lastOutputGain) > GAIN_EPS) {
      this.lastOutputGain = targetGain;
      setTargetSafe(this.outputGain.gain, targetGain, nowSec, HELI_PARAM_TAU_SEC);
    }
    if (Math.abs(targetRotorFreq - this.lastRotorFreq) > FILTER_EPS) {
      this.lastRotorFreq = targetRotorFreq;
      setTargetSafe(this.rotorFilter.frequency, targetRotorFreq, nowSec, HELI_PARAM_TAU_SEC);
    }
    if (Math.abs(targetLfoFreq - this.lastLfoFreq) > FREQ_EPS) {
      this.lastLfoFreq = targetLfoFreq;
      setTargetSafe(this.bladeLfo.frequency, targetLfoFreq, nowSec, HELI_PARAM_TAU_SEC);
    }
    if (Math.abs(targetTurbineFreq - this.lastTurbineFreq) > FREQ_EPS) {
      this.lastTurbineFreq = targetTurbineFreq;
      setTargetSafe(this.turbineOsc.frequency, targetTurbineFreq, nowSec, HELI_PARAM_TAU_SEC);
    }
  }

  silence(nowSec: number): void {
    if (!this.initialized || !this.outputGain) return;
    if (this.lastOutputGain !== 0) {
      this.lastOutputGain = 0;
      setTargetSafe(this.outputGain.gain, 0, nowSec, 0.03);
    }
  }

  dispose(): void {
    if (!this.initialized) return;
    this.initialized = false;
    safeStop(this.noiseSource);
    safeStop(this.bladeLfo);
    safeStop(this.turbineOsc);
    safeDisconnect(this.noiseSource);
    safeDisconnect(this.rotorFilter);
    safeDisconnect(this.rotorChopGain);
    safeDisconnect(this.bladeLfo);
    safeDisconnect(this.bladeLfoDepth);
    safeDisconnect(this.turbineOsc);
    safeDisconnect(this.turbineFilter);
    safeDisconnect(this.turbineGain);
    safeDisconnect(this.outputGain);
    this.noiseSource = null;
    this.rotorFilter = null;
    this.rotorChopGain = null;
    this.bladeLfo = null;
    this.bladeLfoDepth = null;
    this.turbineOsc = null;
    this.turbineFilter = null;
    this.turbineGain = null;
    this.outputGain = null;
  }
}
