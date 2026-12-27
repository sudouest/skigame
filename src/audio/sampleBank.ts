import { clamp } from '../core/math';
import type {
  AudioBufferLike,
  AudioContextLike,
  AudioFetchFn,
  GoldenGlowPreset,
  GoldenGlowSampleManifest,
  PickupSampleManifest,
  PickupSoundPreset,
  PitchedSampleSelection,
  PitchedSampleSpec,
  SampleManifest,
  SoundId,
  TimeoutSampleManifest,
  TimeoutSoundPreset,
} from './types';

interface DecodedPitchedSample {
  readonly rootHz: number;
  readonly buffer: AudioBufferLike;
}

function resolveDefaultFetch(): AudioFetchFn | null {
  if (typeof fetch !== 'function') return null;
  return (input: string) => fetch(input);
}

/**
 * Optional sample-first audio buffer bank.
 * Lazily fetches and decodes optional MP3 clips after user gesture unlock with zero startup blocking.
 * Any network/decode failure or headless Node environment falls back silently to procedural synths.
 */
export class SampleBank {
  private readonly manifest: SampleManifest;
  private readonly handbellSpecs: readonly PitchedSampleSpec[];
  private readonly pickupSpecs: PickupSampleManifest;
  private readonly deliveryPaperUrls: readonly string[];
  private readonly soloCheerUrls: readonly string[];
  private readonly fanfareUrls: readonly string[];
  private readonly goldenGlowSpecs: GoldenGlowSampleManifest;
  private readonly timeoutWhiteoutSpecs: TimeoutSampleManifest;
  private readonly fetchFn: AudioFetchFn | null;
  private readonly buffers = new Map<SoundId, AudioBufferLike[]>();
  private readonly pickupBuffers = new Map<PickupSoundPreset, AudioBufferLike[]>();
  private readonly goldenGlowBuffers = new Map<Exclude<GoldenGlowPreset, 'synth'>, AudioBufferLike>();
  private readonly timeoutWhiteoutBuffers = new Map<
    Exclude<TimeoutSoundPreset, 'synth'>,
    AudioBufferLike
  >();
  private readonly deliveryPaperBuffers: AudioBufferLike[] = [];
  private readonly soloCheerBuffers: AudioBufferLike[] = [];
  private readonly fanfareBuffers: AudioBufferLike[] = [];
  private readonly pitchedBuffers: DecodedPitchedSample[] = [];
  private preloadStarted = false;
  private ready = false;
  private preloadDonePromise: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(
    manifest: SampleManifest = {},
    fetchFn?: AudioFetchFn,
    handbellSamples: readonly PitchedSampleSpec[] = [],
    pickupSamples: PickupSampleManifest = {},
    deliveryPaperSamples: readonly string[] = [],
    soloCheerSamples: readonly string[] = [],
    fanfareSamples: readonly string[] = [],
    goldenGlowSamples: GoldenGlowSampleManifest = {},
    timeoutWhiteoutSamples: TimeoutSampleManifest = {},
  ) {
    this.manifest = manifest;
    this.handbellSpecs = handbellSamples;
    this.pickupSpecs = pickupSamples;
    this.deliveryPaperUrls = deliveryPaperSamples;
    this.soloCheerUrls = soloCheerSamples;
    this.fanfareUrls = fanfareSamples;
    this.goldenGlowSpecs = goldenGlowSamples;
    this.timeoutWhiteoutSpecs = timeoutWhiteoutSamples;
    this.fetchFn = fetchFn ?? resolveDefaultFetch();
  }

  preload(ctx: AudioContextLike): void {
    if (this.disposed || this.preloadStarted) return;
    this.preloadStarted = true;

    const fetcher = this.fetchFn;
    if (!fetcher) {
      this.ready = true;
      return;
    }

    const tasks: Promise<void>[] = [];

    // Enqueue solo cheers and wrapping paper FIRST so solo deliveries never wait behind other cues
    for (let i = 0; i < this.soloCheerUrls.length; i++) {
      const url = this.soloCheerUrls[i];
      if (!url) continue;
      tasks.push(this.loadSingleSoloCheer(ctx, fetcher, url));
    }

    for (let i = 0; i < this.deliveryPaperUrls.length; i++) {
      const url = this.deliveryPaperUrls[i];
      if (!url) continue;
      tasks.push(this.loadSingleDeliveryPaper(ctx, fetcher, url));
    }

    const entries = Object.entries(this.manifest) as Array<[SoundId, readonly string[] | undefined]>;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      const soundId = entry[0];
      const urls = entry[1];
      if (!urls || urls.length === 0) continue;

      for (let u = 0; u < urls.length; u++) {
        const url = urls[u];
        if (!url) continue;
        tasks.push(this.loadSingle(ctx, fetcher, soundId, url));
      }
    }

    for (let i = 0; i < this.fanfareUrls.length; i++) {
      const url = this.fanfareUrls[i];
      if (!url) continue;
      tasks.push(this.loadSingleFanfare(ctx, fetcher, url));
    }

    for (let i = 0; i < this.handbellSpecs.length; i++) {
      const spec = this.handbellSpecs[i]!;
      if (!spec.url || !Number.isFinite(spec.rootHz) || spec.rootHz <= 0) continue;
      tasks.push(this.loadSinglePitched(ctx, fetcher, spec));
    }

    const pickupEntries = Object.entries(this.pickupSpecs) as Array<
      [PickupSoundPreset, readonly string[] | undefined]
    >;
    for (let i = 0; i < pickupEntries.length; i++) {
      const entry = pickupEntries[i]!;
      const preset = entry[0];
      const urls = entry[1];
      if (!urls || urls.length === 0) continue;
      for (let u = 0; u < urls.length; u++) {
        const url = urls[u];
        if (!url) continue;
        tasks.push(this.loadSinglePickup(ctx, fetcher, preset, url));
      }
    }

    const glowEntries = Object.entries(this.goldenGlowSpecs) as Array<
      [Exclude<GoldenGlowPreset, 'synth'>, string | undefined]
    >;
    for (let i = 0; i < glowEntries.length; i++) {
      const entry = glowEntries[i]!;
      const preset = entry[0];
      const url = entry[1];
      if (!url) continue;
      tasks.push(this.loadSingleGoldenGlow(ctx, fetcher, preset, url));
    }

    const timeoutEntries = Object.entries(this.timeoutWhiteoutSpecs) as Array<
      [Exclude<TimeoutSoundPreset, 'synth'>, string | undefined]
    >;
    for (let i = 0; i < timeoutEntries.length; i++) {
      const entry = timeoutEntries[i]!;
      const preset = entry[0];
      const url = entry[1];
      if (!url) continue;
      tasks.push(this.loadSingleTimeoutWhiteout(ctx, fetcher, preset, url));
    }

    if (tasks.length > 0) {
      this.preloadDonePromise = Promise.all(tasks).then(() => {
        this.ready = true;
      });
    } else {
      this.ready = true;
    }
  }

  isReady(): boolean {
    return this.ready;
  }

  hasSoloCheerSpecs(): boolean {
    return this.soloCheerUrls.length > 0;
  }

  whenReady(): Promise<void> {
    return this.preloadDonePromise;
  }

  getBuffer(soundId: SoundId, variantIndex = 0): AudioBufferLike | null {
    if (this.disposed) return null;
    const list = this.buffers.get(soundId);
    if (!list || list.length === 0) return null;
    const safeIdx = Number.isFinite(variantIndex) ? Math.abs(Math.floor(variantIndex)) : 0;
    return list[safeIdx % list.length] ?? null;
  }

  getBufferCount(soundId: SoundId): number {
    if (this.disposed) return 0;
    return this.buffers.get(soundId)?.length ?? 0;
  }

  getPickupBuffer(preset: PickupSoundPreset, variantIndex = 0): AudioBufferLike | null {
    if (this.disposed) return null;
    const list = this.pickupBuffers.get(preset);
    if (list && list.length > 0) {
      const safeIdx = Number.isFinite(variantIndex) ? Math.abs(Math.floor(variantIndex)) : 0;
      return list[safeIdx % list.length] ?? null;
    }
    if (preset === 'sleigh_shake') {
      return this.getBuffer('present_pickup', variantIndex);
    }
    return null;
  }

  getGoldenGlowBuffer(preset: GoldenGlowPreset): AudioBufferLike | null {
    if (this.disposed || preset === 'synth') return null;
    return this.goldenGlowBuffers.get(preset) ?? null;
  }

  getTimeoutWhiteoutBuffer(preset: TimeoutSoundPreset): AudioBufferLike | null {
    if (this.disposed || preset === 'synth') return null;
    return this.timeoutWhiteoutBuffers.get(preset) ?? null;
  }

  getDeliveryPaperBuffer(variantIndex = 0): AudioBufferLike | null {
    if (this.disposed || this.deliveryPaperBuffers.length === 0) return null;
    const safeIdx = Number.isFinite(variantIndex) ? Math.abs(Math.floor(variantIndex)) : 0;
    return this.deliveryPaperBuffers[safeIdx % this.deliveryPaperBuffers.length] ?? null;
  }

  getSoloCheerBuffer(variantIndex = 0): AudioBufferLike | null {
    if (this.disposed || this.soloCheerBuffers.length === 0) return null;
    const safeIdx = Number.isFinite(variantIndex) ? Math.abs(Math.floor(variantIndex)) : 0;
    return this.soloCheerBuffers[safeIdx % this.soloCheerBuffers.length] ?? null;
  }

  getFanfareBuffer(index: number): AudioBufferLike | null {
    if (this.disposed || this.fanfareBuffers.length === 0) return null;
    const safeIdx = Number.isFinite(index) ? Math.abs(Math.floor(index)) : 0;
    return this.fanfareBuffers[safeIdx % this.fanfareBuffers.length] ?? null;
  }

  getFanfareCount(): number {
    return this.disposed ? 0 : this.fanfareBuffers.length;
  }

  hasFanfareSpecs(): boolean {
    return this.fanfareUrls.length > 0;
  }

  hasSamples(soundId: SoundId): boolean {
    if (this.disposed) return false;
    const list = this.buffers.get(soundId);
    return Boolean(list && list.length > 0);
  }

  hasPitchedSamples(): boolean {
    return !this.disposed && this.pitchedBuffers.length > 0;
  }

  getNearestPitched(targetHz: number): PitchedSampleSelection | null {
    if (this.disposed || this.pitchedBuffers.length === 0) return null;
    if (!Number.isFinite(targetHz) || targetHz <= 0) return null;

    let best: DecodedPitchedSample = this.pitchedBuffers[0]!;
    let bestDist = Math.abs(Math.log2(targetHz / best.rootHz));
    for (let i = 1; i < this.pitchedBuffers.length; i++) {
      const candidate = this.pitchedBuffers[i]!;
      const dist = Math.abs(Math.log2(targetHz / candidate.rootHz));
      if (dist < bestDist) {
        bestDist = dist;
        best = candidate;
      }
    }

    return {
      buffer: best.buffer,
      playbackRate: clamp(targetHz / best.rootHz, 0.5, 2.0),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.buffers.clear();
    this.pickupBuffers.clear();
    this.goldenGlowBuffers.clear();
    this.timeoutWhiteoutBuffers.clear();
    this.deliveryPaperBuffers.length = 0;
    this.soloCheerBuffers.length = 0;
    this.fanfareBuffers.length = 0;
    this.pitchedBuffers.length = 0;
  }

  private async loadSingle(
    ctx: AudioContextLike,
    fetcher: AudioFetchFn,
    soundId: SoundId,
    url: string,
  ): Promise<void> {
    try {
      const response = await fetcher(url);
      if (this.disposed || !response || !response.ok) return;
      const rawData = await response.arrayBuffer();
      if (this.disposed || ctx.state === 'closed') return;
      const decoded = await ctx.decodeAudioData(rawData);
      if (this.disposed || !decoded) return;
      let list = this.buffers.get(soundId);
      if (!list) {
        list = [];
        this.buffers.set(soundId, list);
      }
      list.push(decoded);
    } catch {
      // Silently ignore missing files, network errors, or decode errors so procedural fallback runs
    }
  }

  private async loadSinglePitched(
    ctx: AudioContextLike,
    fetcher: AudioFetchFn,
    spec: PitchedSampleSpec,
  ): Promise<void> {
    try {
      const response = await fetcher(spec.url);
      if (this.disposed || !response || !response.ok) return;
      const rawData = await response.arrayBuffer();
      if (this.disposed || ctx.state === 'closed') return;
      const decoded = await ctx.decodeAudioData(rawData);
      if (this.disposed || !decoded) return;
      this.pitchedBuffers.push({ rootHz: spec.rootHz, buffer: decoded });
    } catch {
      // Silently ignore missing files, network errors, or decode errors so procedural fallback runs
    }
  }

  private async loadSinglePickup(
    ctx: AudioContextLike,
    fetcher: AudioFetchFn,
    preset: PickupSoundPreset,
    url: string,
  ): Promise<void> {
    try {
      const response = await fetcher(url);
      if (this.disposed || !response || !response.ok) return;
      const rawData = await response.arrayBuffer();
      if (this.disposed || ctx.state === 'closed') return;
      const decoded = await ctx.decodeAudioData(rawData);
      if (this.disposed || !decoded) return;
      let list = this.pickupBuffers.get(preset);
      if (!list) {
        list = [];
        this.pickupBuffers.set(preset, list);
      }
      list.push(decoded);
    } catch {
      // Silently ignore missing files, network errors, or decode errors so procedural fallback runs
    }
  }

  private async loadSingleDeliveryPaper(
    ctx: AudioContextLike,
    fetcher: AudioFetchFn,
    url: string,
  ): Promise<void> {
    try {
      const response = await fetcher(url);
      if (this.disposed || !response || !response.ok) return;
      const rawData = await response.arrayBuffer();
      if (this.disposed || ctx.state === 'closed') return;
      const decoded = await ctx.decodeAudioData(rawData);
      if (this.disposed || !decoded) return;
      this.deliveryPaperBuffers.push(decoded);
    } catch {
      // Silently ignore missing files, network errors, or decode errors so procedural fallback runs
    }
  }

  private async loadSingleSoloCheer(
    ctx: AudioContextLike,
    fetcher: AudioFetchFn,
    url: string,
  ): Promise<void> {
    try {
      const response = await fetcher(url);
      if (this.disposed || !response || !response.ok) return;
      const rawData = await response.arrayBuffer();
      if (this.disposed || ctx.state === 'closed') return;
      const decoded = await ctx.decodeAudioData(rawData);
      if (this.disposed || !decoded) return;
      this.soloCheerBuffers.push(decoded);
    } catch {
      // Silently ignore missing files, network errors, or decode errors so procedural fallback runs
    }
  }

  private async loadSingleFanfare(
    ctx: AudioContextLike,
    fetcher: AudioFetchFn,
    url: string,
  ): Promise<void> {
    try {
      const response = await fetcher(url);
      if (this.disposed || !response || !response.ok) return;
      const rawData = await response.arrayBuffer();
      if (this.disposed || ctx.state === 'closed') return;
      const decoded = await ctx.decodeAudioData(rawData);
      if (this.disposed || !decoded) return;
      this.fanfareBuffers.push(decoded);
    } catch {
      // Silently ignore missing files, network errors, or decode errors so bell fallback runs
    }
  }

  private async loadSingleGoldenGlow(
    ctx: AudioContextLike,
    fetcher: AudioFetchFn,
    preset: Exclude<GoldenGlowPreset, 'synth'>,
    url: string,
  ): Promise<void> {
    try {
      const response = await fetcher(url);
      if (this.disposed || !response || !response.ok) return;
      const rawData = await response.arrayBuffer();
      if (this.disposed || ctx.state === 'closed') return;
      const decoded = await ctx.decodeAudioData(rawData);
      if (this.disposed || !decoded) return;
      this.goldenGlowBuffers.set(preset, decoded);
    } catch {
      // Silently ignore missing files, network errors, or decode errors so synth fallback runs
    }
  }

  private async loadSingleTimeoutWhiteout(
    ctx: AudioContextLike,
    fetcher: AudioFetchFn,
    preset: Exclude<TimeoutSoundPreset, 'synth'>,
    url: string,
  ): Promise<void> {
    try {
      const response = await fetcher(url);
      if (this.disposed || !response || !response.ok) return;
      const rawData = await response.arrayBuffer();
      if (this.disposed || ctx.state === 'closed') return;
      const decoded = await ctx.decodeAudioData(rawData);
      if (this.disposed || !decoded) return;
      this.timeoutWhiteoutBuffers.set(preset, decoded);
    } catch {
      // Silently ignore missing files, network errors, or decode errors so synth fallback runs
    }
  }
}
