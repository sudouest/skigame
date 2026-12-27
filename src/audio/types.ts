/**
 * Structurally identical to UI OverlayMode without creating an audio -> ui dependency.
 */
export type AudioOverlayMode = 'cover' | 'start' | 'playing' | 'paused' | 'gameover';

export type SoundId =
  | 'ski_glide'
  | 'ski_carve'
  | 'heli_rotor'
  | 'push_off'
  | 'ski_land'
  | 'present_pickup'
  | 'children_cheer'
  | 'golden_glow'
  | 'impact_stumble'
  | 'impact_wipeout'
  | 'chapter_fanfare'
  | 'timeout_whiteout'
  | 'whiteout_angels'
  | 'clock_tick';

export type SoundVolumeKey =
  | 'ski_glide'
  | 'ski_carve'
  | 'heli_rotor'
  | 'push_off'
  | 'ski_land'
  | 'impact_stumble'
  | 'impact_wipeout'
  | 'present_pickup'
  | 'deliver_paper'
  | 'child_cheer_solo'
  | 'children_cheer_group'
  | 'golden_glow'
  | 'clock_tick'
  | 'chapter_fanfare'
  | 'timeout_whiteout'
  | 'whiteout_angels';

export type SoundVolumeMap = Record<SoundVolumeKey, number>;

export type PickupSoundPreset = 'paper_pop' | 'sleigh_shake' | 'sack_plop';

export type GoldenGlowPreset =
  | 'synth'
  | 'celesta_gliss'
  | 'wind_chime'
  | 'sleigh_chime'
  | 'harp_pluck';

export type TimeoutSoundPreset =
  | 'synth'
  | 'vespers_bell'
  | 'harp_sigh'
  | 'alpine_horn'
  | 'music_box'
  | 'whiteout_swell';

export type AudioContextStateLike = 'suspended' | 'running' | 'closed' | 'interrupted';

export interface AudioParamLike {
  value: number;
  setValueAtTime(value: number, startTime: number): unknown;
  linearRampToValueAtTime(value: number, endTime: number): unknown;
  exponentialRampToValueAtTime(value: number, endTime: number): unknown;
  setTargetAtTime(target: number, startTime: number, timeConstant: number): unknown;
  cancelScheduledValues?(cancelTime: number): unknown;
}

export interface AudioNodeLike {
  connect(destination: AudioNodeLike | AudioParamLike): unknown;
  disconnect?(): void;
}

export interface GainNodeLike extends AudioNodeLike {
  readonly gain: AudioParamLike;
}

export type BiquadFilterTypeLike =
  | 'lowpass'
  | 'highpass'
  | 'bandpass'
  | 'lowshelf'
  | 'highshelf'
  | 'peaking'
  | 'notch'
  | 'allpass';

export interface BiquadFilterNodeLike extends AudioNodeLike {
  type: BiquadFilterTypeLike;
  readonly frequency: AudioParamLike;
  readonly Q: AudioParamLike;
  readonly gain?: AudioParamLike;
}

export interface StereoPannerNodeLike extends AudioNodeLike {
  readonly pan: AudioParamLike;
}

export type OscillatorTypeLike = 'sine' | 'square' | 'sawtooth' | 'triangle';

export interface OscillatorNodeLike extends AudioNodeLike {
  type: OscillatorTypeLike;
  readonly frequency: AudioParamLike;
  readonly detune?: AudioParamLike;
  onended?: (() => void) | null;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface AudioBufferLike {
  readonly sampleRate: number;
  readonly length: number;
  readonly duration: number;
  readonly numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

export interface AudioBufferSourceNodeLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
  loop: boolean;
  loopStart?: number;
  loopEnd?: number;
  readonly playbackRate: AudioParamLike;
  onended?: (() => void) | null;
  start(when?: number, offset?: number, duration?: number): void;
  stop(when?: number): void;
}

export interface ConvolverNodeLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
  normalize?: boolean;
}

export interface DynamicsCompressorNodeLike extends AudioNodeLike {
  readonly threshold: AudioParamLike;
  readonly knee: AudioParamLike;
  readonly ratio: AudioParamLike;
  readonly attack: AudioParamLike;
  readonly release: AudioParamLike;
}

export interface AudioContextLike {
  readonly state: AudioContextStateLike;
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly destination: AudioNodeLike;
  onstatechange?: (() => void) | null;
  createGain(): GainNodeLike;
  createBiquadFilter(): BiquadFilterNodeLike;
  createOscillator(): OscillatorNodeLike;
  createBuffer(numberOfChannels: number, length: number, sampleRate: number): AudioBufferLike;
  createBufferSource(): AudioBufferSourceNodeLike;
  createDynamicsCompressor?(): DynamicsCompressorNodeLike;
  createConvolver?(): ConvolverNodeLike;
  createStereoPanner?(): StereoPannerNodeLike;
  decodeAudioData(audioData: ArrayBuffer): Promise<AudioBufferLike>;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  close(): Promise<void>;
}

export type AudioContextFactory = () => AudioContextLike | null;

export interface AudioFetchResponseLike {
  readonly ok: boolean;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type AudioFetchFn = (input: string) => Promise<AudioFetchResponseLike>;

export interface PitchedSampleSpec {
  readonly url: string;
  readonly rootHz: number;
}

export interface PitchedSampleSelection {
  readonly buffer: AudioBufferLike;
  readonly playbackRate: number;
}

export type SampleManifest = Readonly<Partial<Record<SoundId, readonly string[]>>>;

export type PickupSampleManifest = Readonly<Partial<Record<PickupSoundPreset, readonly string[]>>>;

export type GoldenGlowSampleManifest = Readonly<
  Partial<Record<Exclude<GoldenGlowPreset, 'synth'>, string>>
>;

export type TimeoutSampleManifest = Readonly<
  Partial<Record<Exclude<TimeoutSoundPreset, 'synth'>, string>>
>;

export interface AudioEngineOptions {
  readonly initialMuted?: boolean;
  readonly initialPickupSoundPreset?: PickupSoundPreset;
  readonly initialGoldenGlowPreset?: GoldenGlowPreset;
  readonly initialTimeoutSoundPreset?: TimeoutSoundPreset;
  readonly contextFactory?: AudioContextFactory;
  readonly sampleManifest?: SampleManifest;
  readonly handbellSamples?: readonly PitchedSampleSpec[];
  readonly pickupSamples?: PickupSampleManifest;
  readonly goldenGlowSamples?: GoldenGlowSampleManifest;
  readonly timeoutWhiteoutSamples?: TimeoutSampleManifest;
  readonly deliveryPaperSamples?: readonly string[];
  readonly soloCheerSamples?: readonly string[];
  readonly fanfareSamples?: readonly string[];
  readonly fetchFn?: AudioFetchFn;
  readonly nowMs?: () => number;
  readonly randomFn?: () => number;
  readonly masterVolume?: number;
  readonly soundVolumes?: Partial<Readonly<SoundVolumeMap>>;
  readonly enabledFanfareIndices?: readonly number[];
}
