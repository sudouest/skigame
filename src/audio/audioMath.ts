import { clamp } from '../core/math';
import type { AudioBufferLike, AudioContextLike, AudioNodeLike, AudioParamLike } from './types';

export const MIN_AUDIO_FREQ_HZ = 20;
export const MAX_AUDIO_FREQ_HZ = 18000;
export const MAX_AUDIO_GAIN = 1.5;
export const MIN_AUDIO_TAU_SEC = 0.005;

export function safeFreq(hz: number, maxHz = MAX_AUDIO_FREQ_HZ): number {
  if (!Number.isFinite(hz)) return MIN_AUDIO_FREQ_HZ;
  return clamp(hz, MIN_AUDIO_FREQ_HZ, maxHz);
}

export function safeGain(gain: number): number {
  if (!Number.isFinite(gain)) return 0;
  return clamp(gain, 0, MAX_AUDIO_GAIN);
}

export function safeQ(q: number): number {
  if (!Number.isFinite(q)) return 1;
  return clamp(q, 0.1, 20);
}

export function safeTau(tauSec: number): number {
  if (!Number.isFinite(tauSec)) return MIN_AUDIO_TAU_SEC;
  return Math.max(MIN_AUDIO_TAU_SEC, tauSec);
}

export function safeTime(timeSec: number): number {
  if (!Number.isFinite(timeSec) || timeSec < 0) return 0;
  return timeSec;
}

export function setTargetSafe(
  param: AudioParamLike,
  target: number,
  nowSec: number,
  tauSec: number,
): void {
  param.setTargetAtTime(target, safeTime(nowSec), safeTau(tauSec));
}

export function safeStop(
  node: { stop(when?: number): void } | null | undefined,
  when?: number,
): void {
  if (!node) return;
  try {
    if (when !== undefined) {
      node.stop(safeTime(when));
    } else {
      node.stop();
    }
  } catch {
    // Ignore InvalidStateError when node already stopped or never started
  }
}

export function safeDisconnect(node: AudioNodeLike | null | undefined): void {
  if (!node || typeof node.disconnect !== 'function') return;
  try {
    node.disconnect();
  } catch {
    // Ignore disconnect errors on already-detached nodes
  }
}

/**
 * Deterministic xorshift32 noise sample in [-1, 1] for reproducible procedural buffers.
 */
function nextNoiseSample(state: { value: number }): number {
  let x = state.value | 0;
  if (x === 0) x = 0x6d2b79f5;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  state.value = x;
  return ((x >>> 0) / 4294967295) * 2 - 1;
}

/**
 * Generates a seamless looping pink/brown-tinted snow noise buffer with equal-power loop crossfade
 * so continuous ski glide/carve and helicopter blade chop loop with zero boundary clicks.
 */
export function createLoopingNoiseBuffer(
  ctx: AudioContextLike,
  durationSec = 2.0,
  seed = 0x51a7c3,
  brownMix = 0.35,
): AudioBufferLike {
  const sampleRate = Number.isFinite(ctx.sampleRate) && ctx.sampleRate >= 8000 ? ctx.sampleRate : 44100;
  const length = Math.max(256, Math.floor(sampleRate * durationSec));
  const fadeSamples = Math.min(Math.floor(sampleRate * 0.064), Math.floor(length * 0.25));
  const totalSamples = length + fadeSamples;

  const buffer = ctx.createBuffer(1, length, sampleRate);
  const channel = buffer.getChannelData(0);
  const rng = { value: seed | 0 };

  // Paul Kellet pink filter + gentle brown integrator for warm snow/rotor texture
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  let brown = 0;
  const mix = clamp(brownMix, 0, 1);

  const raw = new Float32Array(totalSamples);
  let peak = 1e-4;
  for (let i = 0; i < totalSamples; i++) {
    const white = nextNoiseSample(rng);
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
    b6 = white * 0.115926;

    brown = (brown + 0.04 * white) / 1.04;
    const sample = pink * (1 - mix) + brown * 2.4 * mix;
    raw[i] = sample;
    const abs = Math.abs(sample);
    if (abs > peak) peak = abs;
  }

  const invPeak = 0.82 / peak;
  for (let i = 0; i < length; i++) {
    channel[i] = raw[i]! * invPeak;
  }

  // Equal-power overlap-add wrap across the start so end->start transition is click-free
  for (let i = 0; i < fadeSamples; i++) {
    const t = i / Math.max(1, fadeSamples);
    const fadeIn = Math.sin(t * Math.PI * 0.5);
    const fadeOut = Math.cos(t * Math.PI * 0.5);
    const head = raw[i]! * invPeak;
    const tail = raw[length + i]! * invPeak;
    channel[i] = head * fadeIn + tail * fadeOut;
  }

  return buffer;
}

/**
 * Generates a short deterministic white-noise buffer for filtered one-shot sprays & sleigh bells.
 */
export function createShortWhiteNoiseBuffer(
  ctx: AudioContextLike,
  durationSec = 0.6,
  seed = 0x1337beef,
): AudioBufferLike {
  const sampleRate = Number.isFinite(ctx.sampleRate) && ctx.sampleRate >= 8000 ? ctx.sampleRate : 44100;
  const length = Math.max(128, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const channel = buffer.getChannelData(0);
  const rng = { value: seed | 0 };
  for (let i = 0; i < length; i++) {
    channel[i] = nextNoiseSample(rng) * 0.85;
  }
  return buffer;
}

/**
 * Generates a deterministic stereo impulse response with smooth onset, exponential decay,
 * and gentle 1-pole lowpass damping for a warm snow/timber room tail behind handbells.
 */
export function createBellReverbImpulse(
  ctx: AudioContextLike,
  durationSec = 1.15,
  decayRate = 3.6,
): AudioBufferLike {
  const sampleRate = Number.isFinite(ctx.sampleRate) && ctx.sampleRate >= 8000 ? ctx.sampleRate : 44100;
  const length = Math.max(256, Math.floor(sampleRate * durationSec));
  const onsetSamples = Math.max(1, Math.floor(sampleRate * 0.01));
  const buffer = ctx.createBuffer(2, length, sampleRate);
  const seeds = [0x2468ace1, 0x9e3779b9];

  for (let ch = 0; ch < 2; ch++) {
    const channel = buffer.getChannelData(ch);
    const rng = { value: seeds[ch]! };
    let lpState = 0;
    for (let i = 0; i < length; i++) {
      const t = i / sampleRate;
      const onset = i < onsetSamples ? i / onsetSamples : 1.0;
      const env = onset * Math.exp(-t * decayRate);
      // Warm damping: cutoff tightens slightly over tail length
      const alpha = 0.34 - 0.14 * (i / length);
      lpState += alpha * (nextNoiseSample(rng) - lpState);
      channel[i] = lpState * env * 0.72;
    }
  }

  return buffer;
}
