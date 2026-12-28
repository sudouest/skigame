import { clamp, lerp } from '../core/math';
import type { SurfaceType } from '../sim/contracts';
import {
  createBellReverbImpulse,
  createShortWhiteNoiseBuffer,
  safeDisconnect,
  safeFreq,
  safeGain,
  safeQ,
  safeStop,
  safeTime,
  setTargetSafe,
} from './audioMath';
import type { SampleBank } from './sampleBank';
import type {
  AudioBufferLike,
  AudioContextLike,
  AudioNodeLike,
  ConvolverNodeLike,
  GainNodeLike,
  GoldenGlowPreset,
  OscillatorTypeLike,
  PickupSoundPreset,
  TimeoutSoundPreset,
} from './types';

export interface GoalCheerPlayOut {
  clipIndex: number;
  durationSec: number;
}

export function createGoalCheerPlayOut(): GoalCheerPlayOut {
  return { clipIndex: -1, durationSec: 0 };
}

export const GOAL_VILLAGE_CHEER_STEREO_PAN = 0.45;

type StoppableAudioNode = {
  stop(when?: number): void;
  disconnect?(): void;
  onended?: (() => void) | null;
};

function attachDisconnectOnEnded(
  src: { onended?: (() => void) | null; disconnect?(): void },
  extraNodes?: AudioNodeLike[],
): void {
  src.onended = () => {
    src.onended = null;
    safeDisconnect(src as AudioNodeLike);
    if (extraNodes) {
      for (let i = 0; i < extraNodes.length; i++) {
        safeDisconnect(extraNodes[i]!);
      }
    }
  };
}

interface ActiveLongCue {
  readonly tag:
    | 'delivery'
    | 'goal_cheer_left'
    | 'goal_cheer_right'
    | 'fanfare'
    | 'golden_glow'
    | 'timeout'
    | 'whiteout_angels'
    | 'other';
  readonly stop: (nowSec: number) => void;
  readonly endTimeSec: number;
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Pure Web Audio one-shot synthesizer & hybrid sample playback helper.
 * Produces warm storybook effects for all 11 one-shot cues and tracks stoppable long cues
 * (`chapter_fanfare`, `timeout_whiteout`) so run resets cut cleanly without leaks.
 */
export class SfxSynth {
  private ctx: AudioContextLike | null = null;
  private sfxBus: GainNodeLike | null = null;
  private bellBus: GainNodeLike | null = null;
  private reverbNode: ConvolverNodeLike | null = null;
  private reverbSendGain: GainNodeLike | null = null;
  private shortNoiseBuffer: AudioBufferLike | null = null;
  private readonly activeLongCues: ActiveLongCue[] = [];
  private soloCheerSeq = 0;
  private groupCheerSeq = 0;
  private deliveryPaperSeq = 0;

  init(ctx: AudioContextLike, sfxBus: GainNodeLike): void {
    if (this.ctx === ctx && this.sfxBus === sfxBus) return;
    if (this.ctx) {
      this.dispose();
    }
    this.ctx = ctx;
    this.sfxBus = sfxBus;
    this.shortNoiseBuffer = createShortWhiteNoiseBuffer(ctx, 0.65, 0x1337beef);

    // Dedicated bell bus routed dry + subtle stereo room reverb tail
    const bellBus = ctx.createGain();
    bellBus.gain.value = 1.0;
    bellBus.connect(sfxBus);
    this.bellBus = bellBus;

    if (typeof ctx.createConvolver === 'function') {
      try {
        const convolver = ctx.createConvolver();
        // Warm stone-belfry / alpine-valley stereo reverb tail for church-bell peals
        convolver.buffer = createBellReverbImpulse(ctx, 2.2, 2.05);
        const sendGain = ctx.createGain();
        sendGain.gain.value = 0.28;
        bellBus.connect(convolver);
        convolver.connect(sendGain);
        sendGain.connect(sfxBus);
        this.reverbNode = convolver;
        this.reverbSendGain = sendGain;
      } catch {
        // Degrade cleanly to dry bell bus if ConvolverNode setup fails
        this.reverbNode = null;
        this.reverbSendGain = null;
      }
    }
  }

  /** `push_off`: crisp pole-plant click + pitched snow launch whoosh. */
  playPushOff(nowSec: number, volumeMul = 1.0): void {
    const ctx = this.ctx;
    const bus = this.sfxBus;
    const v = Number.isFinite(volumeMul) ? Math.max(0, volumeMul) : 1.0;
    if (!ctx || !bus || v <= 0) return;
    const t0 = safeTime(nowSec);

    // Pole-plant click
    const clickOsc = ctx.createOscillator();
    clickOsc.type = 'triangle';
    clickOsc.frequency.setValueAtTime(safeFreq(270), t0);
    clickOsc.frequency.exponentialRampToValueAtTime(safeFreq(115), t0 + 0.05);

    const clickGain = ctx.createGain();
    clickGain.gain.setValueAtTime(0.0001, t0);
    clickGain.gain.linearRampToValueAtTime(safeGain(0.18 * v), t0 + 0.005);
    clickGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.06);

    clickOsc.connect(clickGain);
    clickGain.connect(bus);
    clickOsc.start(t0);
    clickOsc.stop(t0 + 0.065);

    // Snow launch whoosh
    if (this.shortNoiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.shortNoiseBuffer;
      noise.loop = false;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.setValueAtTime(safeQ(1.3), t0);
      filter.frequency.setValueAtTime(safeFreq(520), t0);
      filter.frequency.exponentialRampToValueAtTime(safeFreq(1480), t0 + 0.09);
      filter.frequency.exponentialRampToValueAtTime(safeFreq(640), t0 + 0.22);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(safeGain(0.2 * v), t0 + 0.035);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.23);

      noise.connect(filter);
      filter.connect(env);
      env.connect(bus);
      noise.start(t0);
      noise.stop(t0 + 0.24);
    }
  }

  /** `ski_land`: low snow thump + short filtered spray puff scaled by speed and surface. */
  playSkiLand(speed: number, surfaceType: SurfaceType, nowSec: number, volumeMul = 1.0): void {
    const ctx = this.ctx;
    const bus = this.sfxBus;
    const v = Number.isFinite(volumeMul) ? Math.max(0, volumeMul) : 1.0;
    if (!ctx || !bus || v <= 0) return;
    const t0 = safeTime(nowSec);
    const safeSpeed = Number.isFinite(speed) ? Math.max(0, speed) : 10;
    const intensity = clamp(safeSpeed / 22, 0.35, 1.0);

    let thumpStartHz = 115;
    let thumpEndHz = 46;
    let sprayFreqHz = 1150;
    let sprayQ = 1.4;
    if (surfaceType === 'powder') {
      thumpStartHz = 95;
      thumpEndHz = 38;
      sprayFreqHz = 680;
      sprayQ = 0.9;
    } else if (surfaceType === 'ice') {
      thumpStartHz = 155;
      thumpEndHz = 64;
      sprayFreqHz = 1850;
      sprayQ = 2.4;
    } else if (surfaceType === 'rock') {
      thumpStartHz = 145;
      thumpEndHz = 58;
      sprayFreqHz = 1600;
      sprayQ = 2.2;
    }

    const thumpOsc = ctx.createOscillator();
    thumpOsc.type = 'sine';
    thumpOsc.frequency.setValueAtTime(safeFreq(thumpStartHz), t0);
    thumpOsc.frequency.exponentialRampToValueAtTime(safeFreq(thumpEndHz), t0 + 0.11);

    const thumpGain = ctx.createGain();
    thumpGain.gain.setValueAtTime(0.0001, t0);
    thumpGain.gain.linearRampToValueAtTime(safeGain(0.36 * intensity * v), t0 + 0.006);
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.12);

    thumpOsc.connect(thumpGain);
    thumpGain.connect(bus);
    thumpOsc.start(t0);
    thumpOsc.stop(t0 + 0.13);

    if (this.shortNoiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.shortNoiseBuffer;
      noise.loop = false;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(safeFreq(sprayFreqHz), t0);
      filter.Q.setValueAtTime(safeQ(sprayQ), t0);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(safeGain(0.27 * intensity * v), t0 + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.15);

      noise.connect(filter);
      filter.connect(env);
      env.connect(bus);
      noise.start(t0);
      noise.stop(t0 + 0.16);
    }
  }

  /**
   * `present_pickup`: dispatches across 3 selectable non-bell pickup SFX presets:
   * - `'paper_pop'` (#3): wrapping-paper crinkle + crisp hollow pop
   * - `'sleigh_shake'` (#4): sample-first CC0 sleigh-bell shake (metallic noise fallback)
   * - `'sack_plop'` (#5): playful ribbon zip + soft hollow cloth-sack plop
   */
  playPresentPickup(
    sampleBank: SampleBank,
    preset: PickupSoundPreset,
    tierRank: number,
    carriedCount: number,
    isGlowing: boolean,
    nowSec: number,
    volumeMul = 1.0,
    variantOverride?: number,
  ): void {
    const ctx = this.ctx;
    const bus = this.sfxBus;
    const v = Number.isFinite(volumeMul) ? Math.max(0, volumeMul) : 1.0;
    if (!ctx || !bus || v <= 0) return;
    const t0 = safeTime(nowSec);

    const safeRank = clamp(Math.round(Number.isFinite(tierRank) ? tierRank : 1), 1, 5);
    const safeCarried = clamp(Math.floor(Number.isFinite(carriedCount) ? carriedCount : 1), 0, 12);
    const stepNorm = clamp((safeRank - 1 + Math.floor(safeCarried * 0.55)) / 7, 0, 1);
    const variantIdx =
      variantOverride !== undefined && Number.isFinite(variantOverride)
        ? Math.abs(Math.floor(variantOverride)) >>> 0
        : (safeCarried + safeRank) >>> 0;

    // Sample-first playback for all 3 presets (zero procedural oscillators when decoded)
    const sample = sampleBank.getPickupBuffer(preset, variantIdx);
    if (sample) {
      let minRate = 0.96;
      let maxRate = 1.12;
      let peakGain = 0.093;
      let glowDelaySec = 0.068;
      let glowRateMul = 1.1;
      let glowGain = 0.066;
      if (preset === 'sleigh_shake') {
        minRate = 0.95;
        maxRate = 1.13;
        peakGain = 0.084;
        glowDelaySec = 0.072;
        glowRateMul = 1.12;
        glowGain = 0.063;
      } else if (preset === 'sack_plop') {
        minRate = 0.94;
        maxRate = 1.12;
        peakGain = 0.096;
        glowDelaySec = 0.075;
        glowRateMul = 1.09;
        glowGain = 0.069;
      }
      const rate = clamp(lerp(minRate, maxRate, stepNorm), 0.85, 1.3);
      this.playPickupSample(ctx, bus, sample, t0, rate, peakGain * v);
      if (isGlowing) {
        const sample2 = sampleBank.getPickupBuffer(preset, variantIdx + 1) ?? sample;
        this.playPickupSample(
          ctx,
          bus,
          sample2,
          t0 + glowDelaySec,
          clamp(rate * glowRateMul, 0.9, 1.35),
          glowGain * v,
        );
      }
      return;
    }

    if (preset === 'sleigh_shake') {
      // Procedural sleigh-bell fallback: bright staggered metallic jingle bursts + tiny glint tones
      this.playSleighShakeFallback(ctx, bus, stepNorm, isGlowing, t0, v);
      return;
    }

    if (preset === 'sack_plop') {
      // Soft hollow cloth-sack bounce oscillator (created FIRST so osc[0] tracks stepNorm)
      const plopOsc = ctx.createOscillator();
      plopOsc.type = 'triangle';
      const fStart = lerp(280, 410, stepNorm);
      const fDip = lerp(135, 200, stepNorm);
      const fBounce = lerp(210, 310, stepNorm);
      plopOsc.frequency.setValueAtTime(safeFreq(fStart), t0 + 0.032);
      plopOsc.frequency.exponentialRampToValueAtTime(safeFreq(fDip), t0 + 0.06);
      plopOsc.frequency.exponentialRampToValueAtTime(safeFreq(fBounce), t0 + 0.104);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(safeFreq(950), t0 + 0.032);

      const plopEnv = ctx.createGain();
      plopEnv.gain.setValueAtTime(0.0001, t0 + 0.032);
      plopEnv.gain.linearRampToValueAtTime(safeGain(0.28 * v), t0 + 0.039);
      plopEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.165);

      plopOsc.connect(lp);
      lp.connect(plopEnv);
      plopEnv.connect(bus);
      plopOsc.start(t0 + 0.032);
      plopOsc.stop(t0 + 0.175);

      // Soft sack thump cushion
      const thumpOsc = ctx.createOscillator();
      thumpOsc.type = 'sine';
      thumpOsc.frequency.setValueAtTime(safeFreq(130), t0 + 0.035);
      thumpOsc.frequency.exponentialRampToValueAtTime(safeFreq(62), t0 + 0.1);
      const thumpEnv = ctx.createGain();
      thumpEnv.gain.setValueAtTime(0.0001, t0 + 0.035);
      thumpEnv.gain.linearRampToValueAtTime(safeGain(0.18 * v), t0 + 0.041);
      thumpEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.11);
      thumpOsc.connect(thumpEnv);
      thumpEnv.connect(bus);
      thumpOsc.start(t0 + 0.035);
      thumpOsc.stop(t0 + 0.12);

      // Quick upward cloth/ribbon zip
      if (this.shortNoiseBuffer) {
        const zip = ctx.createBufferSource();
        zip.buffer = this.shortNoiseBuffer;
        zip.loop = false;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.setValueAtTime(safeQ(2.0), t0);
        bp.frequency.setValueAtTime(safeFreq(480), t0);
        bp.frequency.exponentialRampToValueAtTime(safeFreq(2100), t0 + 0.052);
        const zipEnv = ctx.createGain();
        zipEnv.gain.setValueAtTime(0.0001, t0);
        zipEnv.gain.linearRampToValueAtTime(safeGain(0.17 * v), t0 + 0.012);
        zipEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.058);
        zip.connect(bp);
        bp.connect(zipEnv);
        zipEnv.connect(bus);
        zip.start(t0);
        zip.stop(t0 + 0.065);
      }

      if (isGlowing) {
        const bonusOsc = ctx.createOscillator();
        bonusOsc.type = 'triangle';
        bonusOsc.frequency.setValueAtTime(safeFreq(fStart * 1.5), t0 + 0.094);
        bonusOsc.frequency.exponentialRampToValueAtTime(safeFreq(fBounce * 1.5), t0 + 0.155);
        const bonusEnv = ctx.createGain();
        bonusEnv.gain.setValueAtTime(0.0001, t0 + 0.094);
        bonusEnv.gain.linearRampToValueAtTime(safeGain(0.17 * v), t0 + 0.102);
        bonusEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.21);
        bonusOsc.connect(bonusEnv);
        bonusEnv.connect(bus);
        bonusOsc.start(t0 + 0.094);
        bonusOsc.stop(t0 + 0.22);

        if (this.shortNoiseBuffer) {
          const swish = ctx.createBufferSource();
          swish.buffer = this.shortNoiseBuffer;
          swish.loop = false;
          const swBp = ctx.createBiquadFilter();
          swBp.type = 'bandpass';
          swBp.Q.setValueAtTime(safeQ(3.2), t0 + 0.06);
          swBp.frequency.setValueAtTime(safeFreq(2400), t0 + 0.06);
          swBp.frequency.exponentialRampToValueAtTime(safeFreq(4400), t0 + 0.14);
          const swEnv = ctx.createGain();
          swEnv.gain.setValueAtTime(0.0001, t0 + 0.06);
          swEnv.gain.linearRampToValueAtTime(safeGain(0.12 * v), t0 + 0.075);
          swEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.155);
          swish.connect(swBp);
          swBp.connect(swEnv);
          swEnv.connect(bus);
          swish.start(t0 + 0.06);
          swish.stop(t0 + 0.165);
        }
      }
      return;
    }

    // Default `'paper_pop'` (#3): warm hollow pop + tactile wrapping-paper crinkle bursts
    const popStartHz = lerp(210, 340, stepNorm);
    const popEndHz = lerp(480, 760, stepNorm);
    const popOsc = ctx.createOscillator();
    popOsc.type = 'sine';
    popOsc.frequency.setValueAtTime(safeFreq(popStartHz), t0 + 0.016);
    popOsc.frequency.exponentialRampToValueAtTime(safeFreq(popEndHz), t0 + 0.058);

    const popLp = ctx.createBiquadFilter();
    popLp.type = 'lowpass';
    popLp.frequency.setValueAtTime(safeFreq(1500), t0 + 0.016);

    const popEnv = ctx.createGain();
    popEnv.gain.setValueAtTime(0.0001, t0 + 0.016);
    popEnv.gain.linearRampToValueAtTime(safeGain(0.26 * v), t0 + 0.022);
    popEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.092);

    popOsc.connect(popLp);
    popLp.connect(popEnv);
    popEnv.connect(bus);
    popOsc.start(t0 + 0.016);
    popOsc.stop(t0 + 0.102);

    if (this.shortNoiseBuffer) {
      const crinkles = [
        { offset: 0.0, freq: 2200, q: 2.8, dur: 0.032, gain: 0.22 },
        { offset: 0.022, freq: 3400, q: 3.4, dur: 0.028, gain: 0.16 },
        { offset: 0.048, freq: 2800, q: 3.6, dur: 0.042, gain: 0.12 },
      ];
      for (let i = 0; i < crinkles.length; i++) {
        const c = crinkles[i]!;
        this.playFilteredNoiseBurst(ctx, bus, c.freq, c.q, t0 + c.offset, c.dur, c.gain * v);
      }
    }

    if (isGlowing) {
      const hiOsc = ctx.createOscillator();
      hiOsc.type = 'sine';
      hiOsc.frequency.setValueAtTime(safeFreq(popStartHz * 1.5), t0 + 0.064);
      hiOsc.frequency.exponentialRampToValueAtTime(safeFreq(popEndHz * 1.5), t0 + 0.112);

      const hiEnv = ctx.createGain();
      hiEnv.gain.setValueAtTime(0.0001, t0 + 0.064);
      hiEnv.gain.linearRampToValueAtTime(safeGain(0.16 * v), t0 + 0.072);
      hiEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.155);

      hiOsc.connect(hiEnv);
      hiEnv.connect(bus);
      hiOsc.start(t0 + 0.064);
      hiOsc.stop(t0 + 0.165);

      if (this.shortNoiseBuffer) {
        this.playFilteredNoiseBurst(ctx, bus, 4600, 4.5, t0 + 0.052, 0.07, 0.12 * v);
      }
    }
  }

  /**
   * `children_cheer`: sample-first (`SampleBank`) layering proportional wrapping-paper unwrapping
   * with either a solo-child cheer (`childCount <= 1`) or multi-child group cheer (`childCount > 1`),
   * cycling sequentially through each 3-clip pool to prevent back-to-back repetition.
   */
  playChildrenCheer(
    sampleBank: SampleBank,
    deliveryZoneId: string,
    countDelivered: number,
    nowSec: number,
    childCount = 2,
    paperVolumeMul = 1.0,
    soloCheerVolumeMul = 1.0,
    groupCheerVolumeMul = 1.0,
    cheerClipIndex?: number,
  ): void {
    const ctx = this.ctx;
    const bus = this.sfxBus;
    if (!ctx || !bus) return;

    const isSoloChild = Number.isFinite(childCount) && childCount <= 1;
    const paperV = Number.isFinite(paperVolumeMul) ? Math.max(0, paperVolumeMul) : 1.0;
    const activeCheerRaw = isSoloChild ? soloCheerVolumeMul : groupCheerVolumeMul;
    const cheerV = Number.isFinite(activeCheerRaw) ? Math.max(0, activeCheerRaw) : 1.0;
    const paperEnabled = paperV > 0;
    const cheerEnabled = cheerV > 0;
    if (!paperEnabled && !cheerEnabled) return;

    const t0 = safeTime(nowSec);
    const safeCount = clamp(Math.floor(Number.isFinite(countDelivered) ? countDelivered : 1), 1, 16);
    const hash = hashString(deliveryZoneId || 'village');
    const hasExplicitClip = cheerClipIndex !== undefined && Number.isFinite(cheerClipIndex);

    let cheerSample: AudioBufferLike | null = null;
    let usingSoloBuffer = false;
    let cheerSeqUsed = 0;
    if (cheerEnabled) {
      if (isSoloChild) {
        const idx = hasExplicitClip ? Math.abs(Math.floor(cheerClipIndex)) >>> 0 : this.soloCheerSeq;
        const soloBuf = sampleBank.getSoloCheerBuffer(idx);
        if (soloBuf) {
          cheerSample = soloBuf;
          usingSoloBuffer = true;
          cheerSeqUsed = idx;
          if (!hasExplicitClip) {
            this.soloCheerSeq = (this.soloCheerSeq + 1) >>> 0;
          }
        }
      }
      if (!cheerSample && (!isSoloChild || !sampleBank.hasSoloCheerSpecs())) {
        const idx = hasExplicitClip ? Math.abs(Math.floor(cheerClipIndex)) >>> 0 : this.groupCheerSeq;
        cheerSample = sampleBank.getBuffer('children_cheer', idx);
        if (cheerSample) {
          cheerSeqUsed = idx;
          if (!hasExplicitClip) {
            this.groupCheerSeq = (this.groupCheerSeq + 1) >>> 0;
          }
        }
      }
    }

    const paperSeqUsed = this.deliveryPaperSeq;
    const paperSample = paperEnabled ? sampleBank.getDeliveryPaperBuffer(paperSeqUsed) : null;
    if (paperSample) {
      this.deliveryPaperSeq = (this.deliveryPaperSeq + 1) >>> 0;
    }

    if (cheerSample || paperSample) {
      this.pruneExpiredLongCues(t0);
      const cueGain = ctx.createGain();
      cueGain.gain.setValueAtTime(1.0, t0);
      cueGain.connect(bus);

      const stoppables: StoppableAudioNode[] = [];
      const extraNodes: AudioNodeLike[] = [];
      let maxEndSec = t0;

      // Layer A: Wrapping-paper unwrapping proportional to parcel count (0.55..2.75 s)
      if (paperSample) {
        const targetDurSec = clamp(0.35 + safeCount * 0.2, 0.55, 2.75);
        const rate = clamp(1.0 + ((paperSeqUsed % 5) - 2) * 0.01, 0.96, 1.04);
        const maxSampleDur = paperSample.duration > 0 ? paperSample.duration / rate : targetDurSec;
        const effectiveDur = Math.max(0.05, Math.min(targetDurSec, maxSampleDur));
        const fadeInSec = Math.min(0.012, effectiveDur * 0.15);
        const fadeOutSec = Math.min(0.22, effectiveDur * 0.3);
        const fadeOutStart = t0 + Math.max(fadeInSec, effectiveDur - fadeOutSec);
        const paperPeakGain = safeGain(
          lerp(0.123, 0.141, clamp((safeCount - 1) / 10, 0, 1)) * paperV,
        );

        const paperSrc = ctx.createBufferSource();
        paperSrc.buffer = paperSample;
        paperSrc.loop = false;
        paperSrc.playbackRate.setValueAtTime(rate, t0);

        const paperGain = ctx.createGain();
        paperGain.gain.setValueAtTime(0.0001, t0);
        paperGain.gain.linearRampToValueAtTime(paperPeakGain, t0 + fadeInSec);
        paperGain.gain.setValueAtTime(paperPeakGain, fadeOutStart);
        paperGain.gain.exponentialRampToValueAtTime(0.0001, t0 + effectiveDur);

        paperSrc.connect(paperGain);
        paperGain.connect(cueGain);
        paperSrc.start(t0);
        paperSrc.stop(t0 + effectiveDur + 0.02);
        stoppables.push(paperSrc);
        extraNodes.push(paperGain);
        if (t0 + effectiveDur > maxEndSec) {
          maxEndSec = t0 + effectiveDur;
        }
      }

      // Layer B: Single-child or multi-child cheer delayed 80 ms behind paper onset when layered
      if (cheerSample) {
        const cheerStart = paperSample ? t0 + 0.08 : t0;
        const cheerRate = clamp(1.0 + ((cheerSeqUsed % 5) - 2) * 0.01, 0.98, 1.02);
        const cheerDur = cheerSample.duration > 0 ? cheerSample.duration / cheerRate : 1.2;
        const cheerFadeIn = Math.min(0.01, cheerDur * 0.15);
        const cheerFadeOut = Math.min(0.2, cheerDur * 0.25);
        const cheerFadeStart = cheerStart + Math.max(cheerFadeIn, cheerDur - cheerFadeOut);
        const cheerPeakGain = usingSoloBuffer
          ? safeGain(lerp(0.048, 0.06, clamp((safeCount - 1) / 8, 0, 1)) * cheerV)
          : safeGain(lerp(0.051, 0.066, clamp((safeCount - 1) / 8, 0, 1)) * cheerV);

        const cheerSrc = ctx.createBufferSource();
        cheerSrc.buffer = cheerSample;
        cheerSrc.loop = false;
        cheerSrc.playbackRate.setValueAtTime(cheerRate, cheerStart);

        const cheerGain = ctx.createGain();
        cheerGain.gain.setValueAtTime(0.0001, cheerStart);
        cheerGain.gain.linearRampToValueAtTime(cheerPeakGain, cheerStart + cheerFadeIn);
        cheerGain.gain.setValueAtTime(cheerPeakGain, cheerFadeStart);
        cheerGain.gain.exponentialRampToValueAtTime(0.0001, cheerStart + cheerDur);

        cheerSrc.connect(cheerGain);
        cheerGain.connect(cueGain);
        cheerSrc.start(cheerStart);
        cheerSrc.stop(cheerStart + cheerDur + 0.02);
        stoppables.push(cheerSrc);
        extraNodes.push(cheerGain);
        if (cheerStart + cheerDur > maxEndSec) {
          maxEndSec = cheerStart + cheerDur;
        }
      }

      this.registerLongCue(cueGain, stoppables, maxEndSec + 0.04, 'delivery', 0.015, 0.05, extraNodes);
      return;
    }

    // Procedural fallback: bright sleigh-bells + joyful chime cascade
    const fallbackV = cheerEnabled ? cheerV : paperV;
    const transpose = 1.0 + ((hash % 3) - 1) * 0.04; // gentle key variation by zone
    const chord = [523.25, 659.25, 783.99, 1046.5, 1174.66];
    const noteCount = safeCount >= 3 ? 5 : 4;
    for (let i = 0; i < noteCount; i++) {
      const freq = chord[i]! * transpose;
      this.playBellNote(ctx, bus, freq, t0 + i * 0.055, 0.32, 0.14 * fallbackV);
    }

    // Crisp festive sleigh-bell jingle bursts
    if (this.shortNoiseBuffer) {
      const jingleOffsets = [0, 0.065, 0.14];
      for (let i = 0; i < jingleOffsets.length; i++) {
        const start = t0 + jingleOffsets[i]!;
        const noise = ctx.createBufferSource();
        noise.buffer = this.shortNoiseBuffer;
        noise.loop = false;

        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(safeFreq(4200 + i * 550), start);
        bp.Q.setValueAtTime(safeQ(5.5), start);

        const env = ctx.createGain();
        env.gain.setValueAtTime(0.0001, start);
        env.gain.linearRampToValueAtTime(safeGain(0.11 * fallbackV), start + 0.008);
        env.gain.exponentialRampToValueAtTime(0.0001, start + 0.11);

        noise.connect(bp);
        bp.connect(env);
        env.connect(bus);
        noise.start(start);
        noise.stop(start + 0.12);
      }
    }
  }

  /**
   * Plays one randomly selected multi-child group cheer clip during Goal Stage village
   * cheering bursts, trimmed cleanly to `maxDurationSec` with a smooth linear fade-out
   * and mixed at standalone crowd gain.
   */
  playGoalVillageCheer(
    sampleBank: SampleBank,
    cheerRatio: number,
    nowSec: number,
    maxDurationSec: number,
    groupCheerVolumeMul = 1.0,
    cheerClipIndex?: number,
    randomFn: () => number = Math.random,
    isCrossfadeIn = false,
    continuous = false,
    side: -1 | 0 | 1 = 0,
    out?: GoalCheerPlayOut,
  ): boolean {
    const ctx = this.ctx;
    const bus = this.sfxBus;
    if (!ctx || !bus) return false;

    const ratio = Number.isFinite(cheerRatio) ? clamp(cheerRatio, 0, 1) : 0;
    const cheerV = Number.isFinite(groupCheerVolumeMul) ? Math.max(0, groupCheerVolumeMul) : 1.0;
    if (ratio <= 0 || cheerV <= 0) return false;

    const clipCount = sampleBank.getBufferCount('children_cheer');
    if (clipCount <= 0) return false;

    const hasExplicitClip = cheerClipIndex !== undefined && Number.isFinite(cheerClipIndex);
    const chosenIdx = hasExplicitClip
      ? Math.abs(Math.floor(cheerClipIndex)) % clipCount
      : Math.floor(clamp(randomFn(), 0, 0.999999) * clipCount);
    const cheerSample = sampleBank.getBuffer('children_cheer', chosenIdx);
    if (!cheerSample) return false;

    const t0 = safeTime(nowSec);
    this.pruneExpiredLongCues(t0);

    const cheerRate = clamp(1.0 + ((chosenIdx % 5) - 2) * 0.01, 0.98, 1.02);
    const fullDur = cheerSample.duration > 0 ? cheerSample.duration / cheerRate : 1.65;
    const capDur =
      !continuous && Number.isFinite(maxDurationSec) && maxDurationSec > 0
        ? maxDurationSec
        : fullDur;
    const effectiveDur = Math.max(0.25, Math.min(fullDur, capDur));
    const isFinalInBurst = !continuous && capDur <= fullDur + 0.25;
    const fadeIn = isCrossfadeIn
      ? Math.min(0.20, effectiveDur * 0.25)
      : Math.min(0.08, effectiveDur * 0.15);
    const fadeOut = isFinalInBurst
      ? Math.min(0.65, effectiveDur * 0.48)
      : Math.min(0.28, effectiveDur * 0.30);
    const fadeStart = t0 + Math.max(fadeIn, effectiveDur - fadeOut);
    const peakGain = safeGain(lerp(0.075, 0.115, ratio) * cheerV);

    const panVal =
      side < 0
        ? -GOAL_VILLAGE_CHEER_STEREO_PAN
        : side > 0
          ? GOAL_VILLAGE_CHEER_STEREO_PAN
          : 0;
    const cueGain = ctx.createGain();
    cueGain.gain.setValueAtTime(1.0, t0);
    let panner: AudioNodeLike | null = null;
    if (panVal !== 0 && typeof ctx.createStereoPanner === 'function') {
      const stereoPanner = ctx.createStereoPanner();
      stereoPanner.pan.setValueAtTime(panVal, t0);
      cueGain.connect(stereoPanner);
      stereoPanner.connect(bus);
      panner = stereoPanner;
    } else {
      cueGain.connect(bus);
    }

    const cheerSrc = ctx.createBufferSource();
    cheerSrc.buffer = cheerSample;
    cheerSrc.loop = false;
    cheerSrc.playbackRate.setValueAtTime(cheerRate, t0);

    const cheerGain = ctx.createGain();
    cheerGain.gain.setValueAtTime(0.0001, t0);
    cheerGain.gain.linearRampToValueAtTime(peakGain, t0 + fadeIn);
    cheerGain.gain.setValueAtTime(peakGain, fadeStart);
    cheerGain.gain.linearRampToValueAtTime(0.0001, t0 + effectiveDur);

    cheerSrc.connect(cheerGain);
    cheerGain.connect(cueGain);
    cheerSrc.start(t0);
    cheerSrc.stop(t0 + effectiveDur + 0.04);

    const cueTag = side > 0 ? 'goal_cheer_right' : 'goal_cheer_left';
    const extraNodes: AudioNodeLike[] = panner ? [cheerGain, panner] : [cheerGain];
    this.registerLongCue(cueGain, [cheerSrc], t0 + effectiveDur + 0.06, cueTag, 0.09, 0.36, extraNodes);
    if (out) {
      out.clipIndex = chosenIdx;
      out.durationSec = effectiveDur;
    }
    return true;
  }

  /**
   * `golden_glow`: plays the selected CC0 sample (default `'harp_pluck'` at calibrated `0.098 * v`
   * gain = 70% of the initial `0.14` baseline), falling back to the ascending pentatonic synth
   * arpeggio (~0.45 s) for `'synth'` or missing clips.
   */
  playGoldenGlow(
    nowSec: number,
    volumeMul = 1.0,
    sampleBank?: SampleBank,
    preset: GoldenGlowPreset = 'harp_pluck',
  ): void {
    const ctx = this.ctx;
    const bus = this.sfxBus;
    const v = Number.isFinite(volumeMul) ? Math.max(0, volumeMul) : 1.0;
    if (!ctx || !bus || v <= 0) return;
    const t0 = safeTime(nowSec);

    if (preset !== 'synth' && sampleBank) {
      const sample = sampleBank.getGoldenGlowBuffer(preset);
      if (sample) {
        this.pruneExpiredLongCues(t0);
        const cueGain = ctx.createGain();
        cueGain.gain.setValueAtTime(safeGain(0.098 * v), t0);
        cueGain.connect(bus);

        const src = ctx.createBufferSource();
        src.buffer = sample;
        src.loop = false;
        src.connect(cueGain);
        src.start(t0);
        const dur = sample.duration > 0 ? sample.duration : 1.2;
        src.stop(t0 + dur + 0.04);
        this.registerLongCue(cueGain, [src], t0 + dur + 0.06, 'golden_glow');
        return;
      }
    }

    const notes = [587.33, 659.25, 783.99, 1046.5, 1174.66, 1567.98];
    for (let i = 0; i < notes.length; i++) {
      const start = t0 + i * 0.058;
      const dur = i === notes.length - 1 ? 0.28 : 0.18;
      this.playBellNote(ctx, bus, notes[i]!, start, dur, 0.13 * v);
    }
  }

  /** `impact_stumble`: muffled cartoon bonk + brief snow puff. */
  playImpactStumble(nowSec: number, volumeMul = 1.0): void {
    const ctx = this.ctx;
    const bus = this.sfxBus;
    const v = Number.isFinite(volumeMul) ? Math.max(0, volumeMul) : 1.0;
    if (!ctx || !bus || v <= 0) return;
    const t0 = safeTime(nowSec);

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(safeFreq(195), t0);
    osc.frequency.exponentialRampToValueAtTime(safeFreq(86), t0 + 0.11);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(safeFreq(680), t0);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(safeGain(0.28 * v), t0 + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.13);

    osc.connect(lp);
    lp.connect(gain);
    gain.connect(bus);
    osc.start(t0);
    osc.stop(t0 + 0.14);

    if (this.shortNoiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.shortNoiseBuffer;
      noise.loop = false;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(safeFreq(900), t0);
      bp.Q.setValueAtTime(safeQ(1.2), t0);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(safeGain(0.14 * v), t0 + 0.01);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.12);

      noise.connect(bp);
      bp.connect(env);
      env.connect(bus);
      noise.start(t0);
      noise.stop(t0 + 0.13);
    }
  }

  /** `impact_wipeout`: bigger comic thud + tumble snow whoosh. */
  playImpactWipeout(nowSec: number, volumeMul = 1.0): void {
    const ctx = this.ctx;
    const bus = this.sfxBus;
    const v = Number.isFinite(volumeMul) ? Math.max(0, volumeMul) : 1.0;
    if (!ctx || !bus || v <= 0) return;
    const t0 = safeTime(nowSec);

    // Primary comic thud
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(safeFreq(150), t0);
    osc.frequency.exponentialRampToValueAtTime(safeFreq(40), t0 + 0.22);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(safeGain(0.38 * v), t0 + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.25);

    osc.connect(gain);
    gain.connect(bus);
    osc.start(t0);
    osc.stop(t0 + 0.26);

    // Secondary soft comic bounce
    const bounce = ctx.createOscillator();
    bounce.type = 'triangle';
    bounce.frequency.setValueAtTime(safeFreq(98), t0 + 0.09);
    bounce.frequency.exponentialRampToValueAtTime(safeFreq(48), t0 + 0.21);

    const bGain = ctx.createGain();
    bGain.gain.setValueAtTime(0.0001, t0 + 0.09);
    bGain.gain.linearRampToValueAtTime(safeGain(0.2 * v), t0 + 0.1);
    bGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.23);

    bounce.connect(bGain);
    bGain.connect(bus);
    bounce.start(t0 + 0.09);
    bounce.stop(t0 + 0.24);

    // Tumble whoosh
    if (this.shortNoiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.shortNoiseBuffer;
      noise.loop = false;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(safeFreq(1250), t0);
      lp.frequency.exponentialRampToValueAtTime(safeFreq(260), t0 + 0.36);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(safeGain(0.25 * v), t0 + 0.025);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.38);

      noise.connect(lp);
      lp.connect(env);
      env.connect(bus);
      noise.start(t0);
      noise.stop(t0 + 0.39);
    }
  }

  /**
   * `chapter_fanfare`: sample-first random CC0 chapter-end sting (`chapter_end_harp/sleigh/bell.mp3`),
   * falling back to the joyful G-major wedding church-bell peal when no fanfare samples are decoded.
   * Tracked with tag `'fanfare'` for clean QA preview cutoff and reset cutoff.
   */
  playChapterFanfare(
    sampleBank: SampleBank,
    isCampaignFinale: boolean,
    nowSec: number,
    variantIndex?: number,
    volumeMul = 1.0,
    enabledVariantIndices?: readonly number[] | null,
  ): void {
    const ctx = this.ctx;
    const v = Number.isFinite(volumeMul) ? Math.max(0, volumeMul) : 1.0;
    if (!ctx || v <= 0) return;
    const t0 = safeTime(nowSec);

    const fanfareCount = sampleBank.getFanfareCount();
    if (fanfareCount > 0 && this.sfxBus) {
      let idx: number;
      if (variantIndex !== undefined && Number.isFinite(variantIndex)) {
        idx = Math.abs(Math.floor(variantIndex)) % fanfareCount;
      } else if (enabledVariantIndices && enabledVariantIndices.length > 0) {
        const picked = enabledVariantIndices[Math.floor(Math.random() * enabledVariantIndices.length)]!;
        idx = Math.abs(Math.floor(picked)) % fanfareCount;
      } else {
        idx = Math.floor(Math.random() * fanfareCount);
      }
      const fanfareBuf = sampleBank.getFanfareBuffer(idx);
      if (fanfareBuf) {
        this.pruneExpiredLongCues(t0);
        const bus = this.sfxBus;
        const cueGain = ctx.createGain();
        cueGain.gain.setValueAtTime(safeGain(0.136 * v), t0);
        cueGain.connect(bus);

        const src = ctx.createBufferSource();
        src.buffer = fanfareBuf;
        src.loop = false;
        src.connect(cueGain);
        src.start(t0);
        const dur = fanfareBuf.duration > 0 ? fanfareBuf.duration : 6.5;
        src.stop(t0 + dur + 0.05);
        this.registerLongCue(cueGain, [src], t0 + dur + 0.08, 'fanfare');
        return;
      }
    }

    const bus = this.bellBus ?? this.sfxBus;
    if (!ctx || !bus) return;
    this.pruneExpiredLongCues(t0);

    const cueGain = ctx.createGain();
    cueGain.gain.setValueAtTime(safeGain(1.0 * v), t0);
    cueGain.connect(bus);

    const stoppables: StoppableAudioNode[] = [];

    const bellNotes = isCampaignFinale
      ? [
          // Opening descending rounds (D5 -> C5 -> B4 -> A4 -> G4)
          { hz: 587.33, offset: 0.0, dur: 2.5, gain: 0.13 }, // D5
          { hz: 523.25, offset: 0.16, dur: 2.5, gain: 0.125 }, // C5
          { hz: 493.88, offset: 0.32, dur: 2.5, gain: 0.125 }, // B4
          { hz: 440.0, offset: 0.48, dur: 2.6, gain: 0.125 }, // A4
          { hz: 392.0, offset: 0.64, dur: 2.8, gain: 0.14 }, // G4
          // First change-ringing wedding cascade
          { hz: 587.33, offset: 0.96, dur: 2.5, gain: 0.13 }, // D5
          { hz: 493.88, offset: 1.12, dur: 2.5, gain: 0.125 }, // B4
          { hz: 392.0, offset: 1.28, dur: 2.7, gain: 0.135 }, // G4
          { hz: 293.66, offset: 1.44, dur: 3.0, gain: 0.135 }, // D4
          { hz: 523.25, offset: 1.62, dur: 2.5, gain: 0.125 }, // C5
          { hz: 440.0, offset: 1.78, dur: 2.6, gain: 0.125 }, // A4
          { hz: 493.88, offset: 1.94, dur: 2.6, gain: 0.13 }, // B4
          { hz: 392.0, offset: 2.1, dur: 2.8, gain: 0.14 }, // G4
          // Second soaring cascade (Ch. 12 finale)
          { hz: 587.33, offset: 2.34, dur: 2.5, gain: 0.13 }, // D5
          { hz: 493.88, offset: 2.5, dur: 2.5, gain: 0.125 }, // B4
          { hz: 523.25, offset: 2.66, dur: 2.5, gain: 0.125 }, // C5
          { hz: 440.0, offset: 2.82, dur: 2.6, gain: 0.125 }, // A4
          { hz: 493.88, offset: 2.98, dur: 2.6, gain: 0.13 }, // B4
          { hz: 392.0, offset: 3.14, dur: 2.8, gain: 0.135 }, // G4
          { hz: 440.0, offset: 3.3, dur: 2.7, gain: 0.13 }, // A4
          { hz: 293.66, offset: 3.46, dur: 3.1, gain: 0.14 }, // D4
          // Grand celebratory tower cadence
          { hz: 587.33, offset: 3.74, dur: 2.7, gain: 0.135 }, // D5
          { hz: 392.0, offset: 3.9, dur: 3.0, gain: 0.145 }, // G4
          { hz: 196.0, offset: 3.94, dur: 3.6, gain: 0.15 }, // G3 tenor bell
          { hz: 293.66, offset: 4.08, dur: 3.2, gain: 0.135 }, // D4
          { hz: 587.33, offset: 4.24, dur: 2.8, gain: 0.14 }, // crowning D5
        ]
      : [
          // Opening descending rounds (D5 -> C5 -> B4 -> A4 -> G4)
          { hz: 587.33, offset: 0.0, dur: 2.5, gain: 0.13 }, // D5
          { hz: 523.25, offset: 0.16, dur: 2.5, gain: 0.125 }, // C5
          { hz: 493.88, offset: 0.32, dur: 2.5, gain: 0.125 }, // B4
          { hz: 440.0, offset: 0.48, dur: 2.6, gain: 0.125 }, // A4
          { hz: 392.0, offset: 0.64, dur: 2.8, gain: 0.14 }, // G4
          // Joyous change-ringing wedding cascade
          { hz: 587.33, offset: 0.96, dur: 2.5, gain: 0.13 }, // D5
          { hz: 493.88, offset: 1.12, dur: 2.5, gain: 0.125 }, // B4
          { hz: 392.0, offset: 1.28, dur: 2.7, gain: 0.135 }, // G4
          { hz: 293.66, offset: 1.44, dur: 3.0, gain: 0.135 }, // D4
          { hz: 523.25, offset: 1.62, dur: 2.5, gain: 0.125 }, // C5
          { hz: 440.0, offset: 1.78, dur: 2.6, gain: 0.125 }, // A4
          { hz: 493.88, offset: 1.94, dur: 2.6, gain: 0.13 }, // B4
          { hz: 392.0, offset: 2.1, dur: 2.8, gain: 0.14 }, // G4
          // Triumphant wedding tower cadence
          { hz: 587.33, offset: 2.34, dur: 2.6, gain: 0.135 }, // D5
          { hz: 493.88, offset: 2.5, dur: 2.6, gain: 0.13 }, // B4
          { hz: 392.0, offset: 2.66, dur: 3.0, gain: 0.145 }, // G4
          { hz: 196.0, offset: 2.7, dur: 3.6, gain: 0.15 }, // G3 tenor bell
          { hz: 293.66, offset: 2.84, dur: 3.2, gain: 0.135 }, // D4
        ];

    for (let i = 0; i < bellNotes.length; i++) {
      const n = bellNotes[i]!;
      this.playHandbellNote(
        ctx,
        cueGain,
        sampleBank,
        n.hz,
        t0 + n.offset,
        n.dur,
        n.gain,
        stoppables,
      );
    }

    const totalDur = isCampaignFinale ? 6.6 : 5.2;
    this.registerLongCue(cueGain, stoppables, t0 + totalDur, 'fanfare');
  }

  /**
   * `timeout_whiteout`: plays the selected CC0 sample (default `'alpine_horn'` at `0.14 * v`),
   * falling back to the gentle descending dusk bell / wind-chime synth cadence. Tracked with tag
   * `'timeout'` for clean overlap and reset cutoff.
   */
  playTimeoutWhiteout(
    nowSec: number,
    volumeMul = 1.0,
    sampleBank?: SampleBank,
    preset: TimeoutSoundPreset = 'alpine_horn',
  ): void {
    const ctx = this.ctx;
    const bus = this.sfxBus;
    const v = Number.isFinite(volumeMul) ? Math.max(0, volumeMul) : 1.0;
    if (!ctx || !bus || v <= 0) return;
    const t0 = safeTime(nowSec);
    this.pruneExpiredLongCues(t0);

    if (preset !== 'synth' && sampleBank) {
      const sample = sampleBank.getTimeoutWhiteoutBuffer(preset);
      if (sample) {
        const cueGain = ctx.createGain();
        cueGain.gain.setValueAtTime(safeGain(0.14 * v), t0);
        cueGain.connect(bus);

        const src = ctx.createBufferSource();
        src.buffer = sample;
        src.loop = false;
        src.connect(cueGain);
        src.start(t0);
        const dur = sample.duration > 0 ? sample.duration : 2.6;
        src.stop(t0 + dur + 0.04);
        this.registerLongCue(cueGain, [src], t0 + dur + 0.06, 'timeout');
        return;
      }
    }

    const cueGain = ctx.createGain();
    cueGain.gain.setValueAtTime(safeGain(1.0 * v), t0);
    cueGain.connect(bus);

    const stoppables: Array<{ stop(when?: number): void }> = [];

    const chimeNotes = [659.25, 587.33, 493.88, 392.0]; // E5 -> D5 -> B4 -> G4
    for (let i = 0; i < chimeNotes.length; i++) {
      const start = t0 + i * 0.21;
      const dur = i === chimeNotes.length - 1 ? 0.65 : 0.42;
      const osc = this.playBellNote(ctx, cueGain, chimeNotes[i]!, start, dur, 0.13);
      stoppables.push(osc);
    }

    if (this.shortNoiseBuffer) {
      const breeze = ctx.createBufferSource();
      breeze.buffer = this.shortNoiseBuffer;
      breeze.loop = true;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(safeFreq(620), t0);
      bp.frequency.exponentialRampToValueAtTime(safeFreq(320), t0 + 1.15);
      bp.Q.setValueAtTime(safeQ(1.8), t0);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(safeGain(0.08), t0 + 0.22);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.2);

      breeze.connect(bp);
      bp.connect(env);
      env.connect(cueGain);
      breeze.start(t0);
      breeze.stop(t0 + 1.24);
      stoppables.push(breeze);
    }

    this.registerLongCue(cueGain, stoppables, t0 + 1.3, 'timeout');
  }

  /**
   * `whiteout_angels`: plays the bespoke `4.75 s` CC0 whiteout-and-angels swell (`0.14 * v`)
   * timed to end as the angels disappear from screen, with a soft filtered wind + F-major pad
   * fallback when no sample is loaded. Tracked with tag `'whiteout_angels'` and gentle fade-out.
   */
  playWhiteoutAngels(
    nowSec: number,
    volumeMul = 1.0,
    sampleBank?: SampleBank,
    delaySec = 0,
  ): void {
    const ctx = this.ctx;
    const bus = this.sfxBus;
    const v = Number.isFinite(volumeMul) ? Math.max(0, volumeMul) : 1.0;
    if (!ctx || !bus || v <= 0) return;
    const t0 = safeTime(nowSec + Math.max(0, Number.isFinite(delaySec) ? delaySec : 0));
    this.pruneExpiredLongCues(safeTime(nowSec));

    const sample = sampleBank?.getTimeoutWhiteoutBuffer('whiteout_swell') ?? null;
    if (sample) {
      const cueGain = ctx.createGain();
      cueGain.gain.setValueAtTime(safeGain(0.14 * v), t0);
      cueGain.connect(bus);

      const src = ctx.createBufferSource();
      src.buffer = sample;
      src.loop = false;
      src.connect(cueGain);
      src.start(t0);
      const dur = sample.duration > 0 ? sample.duration : 4.75;
      src.stop(t0 + dur + 0.04);
      this.registerLongCue(cueGain, [src], t0 + dur + 0.06, 'whiteout_angels', 0.045, 0.16);
      return;
    }

    // Procedural fallback: gentle 4.75 s winter wind swell + soft F-major pad
    const dur = 4.75;
    const cueGain = ctx.createGain();
    cueGain.gain.setValueAtTime(safeGain(1.0 * v), t0);
    cueGain.connect(bus);
    const stoppables: Array<{ stop(when?: number): void }> = [];

    if (this.shortNoiseBuffer) {
      const wind = ctx.createBufferSource();
      wind.buffer = this.shortNoiseBuffer;
      wind.loop = true;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(safeFreq(420), t0);
      bp.frequency.exponentialRampToValueAtTime(safeFreq(900), t0 + 0.6);
      bp.frequency.exponentialRampToValueAtTime(safeFreq(380), t0 + dur);
      bp.Q.setValueAtTime(safeQ(1.4), t0);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(safeGain(0.08), t0 + 0.5);
      env.gain.setValueAtTime(safeGain(0.06), t0 + 3.1);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

      wind.connect(bp);
      bp.connect(env);
      env.connect(cueGain);
      wind.start(t0);
      wind.stop(t0 + dur + 0.05);
      stoppables.push(wind);
    }

    const padFreqs = [349.23, 440.0, 523.25]; // F4, A4, C5
    for (let i = 0; i < padFreqs.length; i++) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(safeFreq(padFreqs[i]!), t0);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(safeGain(0.045), t0 + 0.65);
      env.gain.setValueAtTime(safeGain(0.04), t0 + 3.1);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

      osc.connect(env);
      env.connect(cueGain);
      osc.start(t0);
      osc.stop(t0 + dur + 0.05);
      stoppables.push(osc);
    }

    this.registerLongCue(cueGain, stoppables, t0 + dur + 0.06, 'whiteout_angels', 0.045, 0.16);
  }

  /** `clock_tick`: alternating warm wooden tick/tock scaling smoothly with urgency in [0, 1]. */
  playClockTick(urgency01: number, isTock: boolean, nowSec: number, volumeMul = 1.0): void {
    const ctx = this.ctx;
    const bus = this.sfxBus;
    const v = Number.isFinite(volumeMul) ? Math.max(0, volumeMul) : 1.0;
    if (!ctx || !bus || v <= 0) return;
    const t0 = safeTime(nowSec);
    const u = Number.isFinite(urgency01) ? clamp(urgency01, 0, 1) : 0;

    const baseHz = isTock ? lerp(640, 920, u) : lerp(820, 1180, u);
    const decaySec = lerp(0.036, 0.022, u);
    const gainLevel = safeGain(lerp(0.095, 0.23, u) * v);

    const bodyOsc = ctx.createOscillator();
    bodyOsc.type = 'triangle';
    bodyOsc.frequency.setValueAtTime(safeFreq(baseHz), t0);
    bodyOsc.frequency.exponentialRampToValueAtTime(safeFreq(baseHz * 0.65), t0 + decaySec);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(safeFreq(baseHz * 1.15), t0);
    bp.Q.setValueAtTime(safeQ(lerp(2.0, 3.6, u)), t0);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(gainLevel, t0 + 0.0025);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + decaySec);

    bodyOsc.connect(bp);
    bp.connect(env);
    env.connect(bus);
    bodyOsc.start(t0);
    bodyOsc.stop(t0 + decaySec + 0.006);
  }

  /** Stops any in-flight Goal Stage village cheering cues for one side (or both when omitted). */
  stopGoalVillageCheerCues(nowSec: number, side?: -1 | 1): void {
    const t0 = safeTime(nowSec);
    let writeIdx = 0;
    for (let i = 0; i < this.activeLongCues.length; i++) {
      const cue = this.activeLongCues[i]!;
      const match =
        side === -1
          ? cue.tag === 'goal_cheer_left'
          : side === 1
            ? cue.tag === 'goal_cheer_right'
            : cue.tag === 'goal_cheer_left' || cue.tag === 'goal_cheer_right';
      if (match) {
        cue.stop(t0);
      } else {
        this.activeLongCues[writeIdx++] = cue;
      }
    }
    this.activeLongCues.length = writeIdx;
  }

  /** Stops any in-flight delivery cues (`children_cheer` / wrapping paper) without cutting fanfares. */
  stopDeliveryCues(nowSec: number): void {
    const t0 = safeTime(nowSec);
    let writeIdx = 0;
    for (let i = 0; i < this.activeLongCues.length; i++) {
      const cue = this.activeLongCues[i]!;
      if (cue.tag === 'delivery') {
        cue.stop(t0);
      } else {
        this.activeLongCues[writeIdx++] = cue;
      }
    }
    this.activeLongCues.length = writeIdx;
  }

  /** Stops any in-flight fanfare previews without cutting delivery cues or timeout chimes. */
  stopFanfareCues(nowSec: number): void {
    const t0 = safeTime(nowSec);
    let writeIdx = 0;
    for (let i = 0; i < this.activeLongCues.length; i++) {
      const cue = this.activeLongCues[i]!;
      if (cue.tag === 'fanfare') {
        cue.stop(t0);
      } else {
        this.activeLongCues[writeIdx++] = cue;
      }
    }
    this.activeLongCues.length = writeIdx;
  }

  /** Stops any in-flight `golden_glow` sample cues without cutting other cues. */
  stopGoldenGlowCues(nowSec: number): void {
    const t0 = safeTime(nowSec);
    let writeIdx = 0;
    for (let i = 0; i < this.activeLongCues.length; i++) {
      const cue = this.activeLongCues[i]!;
      if (cue.tag === 'golden_glow') {
        cue.stop(t0);
      } else {
        this.activeLongCues[writeIdx++] = cue;
      }
    }
    this.activeLongCues.length = writeIdx;
  }

  /** Stops any in-flight `timeout_whiteout` cues (synth or sample) without cutting other cues. */
  stopTimeoutCues(nowSec: number): void {
    const t0 = safeTime(nowSec);
    let writeIdx = 0;
    for (let i = 0; i < this.activeLongCues.length; i++) {
      const cue = this.activeLongCues[i]!;
      if (cue.tag === 'timeout') {
        cue.stop(t0);
      } else {
        this.activeLongCues[writeIdx++] = cue;
      }
    }
    this.activeLongCues.length = writeIdx;
  }

  /** Stops any in-flight `whiteout_angels` swell cues without cutting other cues. */
  stopWhiteoutAngelsCues(nowSec: number): void {
    const t0 = safeTime(nowSec);
    let writeIdx = 0;
    for (let i = 0; i < this.activeLongCues.length; i++) {
      const cue = this.activeLongCues[i]!;
      if (cue.tag === 'whiteout_angels') {
        cue.stop(t0);
      } else {
        this.activeLongCues[writeIdx++] = cue;
      }
    }
    this.activeLongCues.length = writeIdx;
  }

  /** Stops any in-flight long cues (`chapter_fanfare`, `timeout_whiteout`, deliveries) cleanly on reset. */
  stopLongCues(nowSec: number): void {
    const t0 = safeTime(nowSec);
    for (let i = 0; i < this.activeLongCues.length; i++) {
      this.activeLongCues[i]!.stop(t0);
    }
    this.activeLongCues.length = 0;
  }

  dispose(): void {
    this.stopLongCues(this.ctx ? this.ctx.currentTime : 0);
    if (this.reverbNode) {
      this.reverbNode.buffer = null;
    }
    safeDisconnect(this.reverbSendGain);
    safeDisconnect(this.reverbNode);
    safeDisconnect(this.bellBus);
    this.reverbSendGain = null;
    this.reverbNode = null;
    this.bellBus = null;
    this.ctx = null;
    this.sfxBus = null;
    this.shortNoiseBuffer = null;
  }

  private playHandbellPartial(
    ctx: AudioContextLike,
    dest: AudioNodeLike,
    freqHz: number,
    startSec: number,
    attackSec: number,
    durationSec: number,
    peakGain: number,
    stoppables?: StoppableAudioNode[],
  ): void {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(safeFreq(freqHz), startSec);

    const dur = Math.max(0.02, durationSec);
    const atk = Math.min(attackSec, dur * 0.4);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startSec);
    env.gain.linearRampToValueAtTime(safeGain(peakGain), startSec + atk);
    env.gain.exponentialRampToValueAtTime(0.0001, startSec + dur);

    osc.connect(env);
    env.connect(dest);
    osc.start(startSec);
    osc.stop(startSec + dur + 0.01);
    if (stoppables) {
      stoppables.push(osc);
    } else {
      attachDisconnectOnEnded(osc, [env]);
    }
  }

  /**
   * Sample-first concert handbell note: plays the nearest pitch-shifted CC0 recording when
   * available, falling back to a Chowning FM metallic bronze bell (inharmonic 2.756x modulator
   * clang decaying into a warm split-mode ring + clapper transient).
   */
  private playHandbellNote(
    ctx: AudioContextLike,
    dest: AudioNodeLike,
    sampleBank: SampleBank,
    freqHz: number,
    startSec: number,
    durationSec: number,
    peakGain: number,
    stoppables?: StoppableAudioNode[],
  ): void {
    const selection = sampleBank.getNearestPitched(freqHz);
    if (selection) {
      const { buffer, playbackRate } = selection;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = false;
      src.playbackRate.setValueAtTime(playbackRate, startSec);

      const maxSampleDur = buffer.duration > 0 ? buffer.duration / playbackRate : durationSec;
      const effectiveDur = Math.max(0.25, Math.min(durationSec, maxSampleDur));
      const fadeStart = startSec + effectiveDur * 0.78;
      const sampleGain = safeGain(peakGain * 2.1);

      const noteGain = ctx.createGain();
      noteGain.gain.setValueAtTime(sampleGain, startSec);
      noteGain.gain.setValueAtTime(sampleGain, fadeStart);
      noteGain.gain.exponentialRampToValueAtTime(0.0001, startSec + effectiveDur);

      src.connect(noteGain);
      noteGain.connect(dest);
      src.start(startSec);
      src.stop(startSec + effectiveDur + 0.02);
      stoppables?.push(src);
      return;
    }

    // Procedural fallback: Chowning FM metallic bronze strike + split-mode partials
    const dur = Math.max(0.18, durationSec);
    const carrier = ctx.createOscillator();
    carrier.type = 'sine';
    carrier.frequency.setValueAtTime(safeFreq(freqHz), startSec);

    // Non-integer FM modulator (1 : 2.756) decaying rapidly over 90 ms for bronze clang bloom
    const modHz = freqHz * 2.756;
    if (modHz <= 16000) {
      const modulator = ctx.createOscillator();
      modulator.type = 'sine';
      modulator.frequency.setValueAtTime(safeFreq(modHz), startSec);

      const fmDepth = ctx.createGain();
      fmDepth.gain.setValueAtTime(Math.max(1, freqHz * 1.4), startSec);
      fmDepth.gain.exponentialRampToValueAtTime(0.01, startSec + 0.09);

      modulator.connect(fmDepth);
      fmDepth.connect(carrier.frequency);
      modulator.start(startSec);
      modulator.stop(startSec + 0.11);
      stoppables?.push(modulator);
    }

    const carrierEnv = ctx.createGain();
    carrierEnv.gain.setValueAtTime(0.0001, startSec);
    carrierEnv.gain.linearRampToValueAtTime(safeGain(peakGain * 0.78), startSec + 0.0025);
    carrierEnv.gain.exponentialRampToValueAtTime(0.0001, startSec + dur);
    carrier.connect(carrierEnv);
    carrierEnv.connect(dest);
    carrier.start(startSec);
    carrier.stop(startSec + dur + 0.01);
    stoppables?.push(carrier);

    // Split-mode doublet B for natural bronze beating (~1-2.5 Hz shimmer)
    this.playHandbellPartial(
      ctx,
      dest,
      freqHz * 1.0022,
      startSec,
      0.0035,
      dur * 0.92,
      peakGain * 0.36,
      stoppables,
    );
    // Signature concert-handbell 12th overtone
    this.playHandbellPartial(
      ctx,
      dest,
      freqHz * 3.004,
      startSec,
      0.0015,
      Math.max(0.06, dur * 0.38),
      peakGain * 0.24,
      stoppables,
    );
    // Soft octave body
    this.playHandbellPartial(
      ctx,
      dest,
      freqHz * 2.001,
      startSec,
      0.002,
      Math.max(0.08, dur * 0.45),
      peakGain * 0.13,
      stoppables,
    );
    // Felt/brass clapper transient
    if (this.shortNoiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.shortNoiseBuffer;
      noise.loop = false;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(safeFreq(clamp(freqHz * 3.4, 1800, 5200)), startSec);
      bp.Q.setValueAtTime(safeQ(3.2), startSec);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, startSec);
      env.gain.linearRampToValueAtTime(safeGain(peakGain * 0.14), startSec + 0.0015);
      env.gain.exponentialRampToValueAtTime(0.0001, startSec + 0.022);

      noise.connect(bp);
      bp.connect(env);
      env.connect(dest);
      noise.start(startSec);
      noise.stop(startSec + 0.026);
      stoppables?.push(noise);
    }
  }

  private playPickupSample(
    ctx: AudioContextLike,
    dest: AudioNodeLike,
    buffer: AudioBufferLike,
    startSec: number,
    playbackRate: number,
    peakGain: number,
  ): void {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = false;
    src.playbackRate.setValueAtTime(playbackRate, startSec);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(safeGain(peakGain), startSec);

    src.connect(gain);
    gain.connect(dest);
    attachDisconnectOnEnded(src, [gain]);
    src.start(startSec);
  }

  private playSleighShakeFallback(
    ctx: AudioContextLike,
    dest: AudioNodeLike,
    stepNorm: number,
    isGlowing: boolean,
    t0: number,
    volumeMul = 1.0,
  ): void {
    const pitchScale = lerp(0.94, 1.12, stepNorm);
    if (this.shortNoiseBuffer) {
      this.playFilteredNoiseBurst(ctx, dest, 3800 * pitchScale, 5.5, t0, 0.095, 0.16 * volumeMul);
      this.playFilteredNoiseBurst(ctx, dest, 5400 * pitchScale, 5.5, t0 + 0.024, 0.09, 0.14 * volumeMul);
      this.playFilteredNoiseBurst(ctx, dest, 7200 * pitchScale, 5.5, t0 + 0.052, 0.11, 0.12 * volumeMul);
      if (isGlowing) {
        this.playFilteredNoiseBurst(ctx, dest, 6100 * pitchScale, 6.0, t0 + 0.088, 0.12, 0.13 * volumeMul);
      }
    }
    this.playTone(ctx, dest, 'sine', 2600 * pitchScale, t0 + 0.008, 0.08, 0.045 * volumeMul);
    if (isGlowing) {
      this.playTone(ctx, dest, 'sine', 3450 * pitchScale, t0 + 0.068, 0.1, 0.045 * volumeMul);
    }
  }

  private playFilteredNoiseBurst(
    ctx: AudioContextLike,
    dest: AudioNodeLike,
    freqHz: number,
    q: number,
    startSec: number,
    durationSec: number,
    peakGain: number,
  ): void {
    if (!this.shortNoiseBuffer) return;
    const noise = ctx.createBufferSource();
    noise.buffer = this.shortNoiseBuffer;
    noise.loop = false;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(safeFreq(freqHz, 12000), startSec);
    bp.Q.setValueAtTime(safeQ(q), startSec);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startSec);
    env.gain.linearRampToValueAtTime(safeGain(peakGain), startSec + Math.min(0.004, durationSec * 0.2));
    env.gain.exponentialRampToValueAtTime(0.0001, startSec + Math.max(0.015, durationSec));

    noise.connect(bp);
    bp.connect(env);
    env.connect(dest);
    attachDisconnectOnEnded(noise, [bp, env]);
    noise.start(startSec);
    noise.stop(startSec + Math.max(0.02, durationSec) + 0.01);
  }

  private playBellNote(
    ctx: AudioContextLike,
    dest: AudioNodeLike,
    freqHz: number,
    startSec: number,
    durationSec: number,
    peakGain: number,
  ): StoppableAudioNode {
    return this.playTone(ctx, dest, 'sine', freqHz, startSec, durationSec, peakGain);
  }

  private playTone(
    ctx: AudioContextLike,
    dest: AudioNodeLike,
    type: OscillatorTypeLike,
    freqHz: number,
    startSec: number,
    durationSec: number,
    peakGain: number,
  ): StoppableAudioNode {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(safeFreq(freqHz), startSec);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startSec);
    env.gain.linearRampToValueAtTime(safeGain(peakGain), startSec + 0.005);
    env.gain.exponentialRampToValueAtTime(0.0001, startSec + Math.max(0.02, durationSec));

    osc.connect(env);
    env.connect(dest);
    attachDisconnectOnEnded(osc, [env]);
    osc.start(startSec);
    osc.stop(startSec + Math.max(0.025, durationSec) + 0.01);
    return osc;
  }

  private registerLongCue(
    cueGain: GainNodeLike,
    stoppables: StoppableAudioNode[],
    endTimeSec: number,
    tag: ActiveLongCue['tag'] = 'other',
    fadeTauSec = 0.015,
    stopDelaySec = 0.05,
    extraNodesToDisconnect?: AudioNodeLike[],
  ): void {
    let stopped = false;
    let remaining = stoppables.length;
    const entry: ActiveLongCue = {
      tag,
      endTimeSec,
      stop: (now: number) => {
        if (stopped) return;
        stopped = true;
        cueGain.gain.cancelScheduledValues?.(now);
        setTargetSafe(cueGain.gain, 0, now, fadeTauSec);
        for (let i = 0; i < stoppables.length; i++) {
          safeStop(stoppables[i], now + stopDelaySec);
        }
      },
    };
    const finalize = (): void => {
      const idx = this.activeLongCues.indexOf(entry);
      if (idx >= 0) {
        this.activeLongCues.splice(idx, 1);
      }
      safeDisconnect(cueGain);
      if (extraNodesToDisconnect) {
        for (let i = 0; i < extraNodesToDisconnect.length; i++) {
          safeDisconnect(extraNodesToDisconnect[i]!);
        }
      }
    };
    if (remaining > 0) {
      for (let i = 0; i < stoppables.length; i++) {
        const src = stoppables[i]!;
        src.onended = () => {
          src.onended = null;
          safeDisconnect(src as unknown as AudioNodeLike);
          remaining--;
          if (remaining <= 0) {
            finalize();
          }
        };
      }
    }
    this.activeLongCues.push(entry);
  }

  private pruneExpiredLongCues(nowSec: number): void {
    let writeIdx = 0;
    for (let i = 0; i < this.activeLongCues.length; i++) {
      const cue = this.activeLongCues[i]!;
      if (cue.endTimeSec > nowSec) {
        this.activeLongCues[writeIdx++] = cue;
      }
    }
    this.activeLongCues.length = writeIdx;
  }
}
