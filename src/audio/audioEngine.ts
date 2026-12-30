import { LEVEL_TRANSITION_TUNING } from '../content/campaignLevels';
import { getDeliveryZoneDef } from '../content/deliveryZones';
import {
  computeGoalVillageCheerRatio,
  computeGoalVillageSideCheerRatio,
  createGoalVillageCheerTimelineSample,
  sampleGoalVillageCheerTimeline,
  type GoalVillageCheerTimelineSample,
  type GoalVillageSide,
} from '../content/goalVillage';
import { getPresentDef } from '../content/presents';
import type { EventBus, Unsubscribe } from '../core/eventBus';
import { clamp, clampFinite, lerp } from '../core/math';
import type { ReadonlySimState, SimEventMap, SurfaceType } from '../sim/contracts';
import { safeDisconnect, safeGain, safeTime, setTargetSafe } from './audioMath';
import { HeliRotorSynth } from './heliRotorSynth';
import { SampleBank } from './sampleBank';
import { createGoalCheerPlayOut, SfxSynth } from './sfxSynth';
import { SkiSurfaceSynth } from './skiSurfaceSynth';
import {
  DEFAULT_SOUND_VOLUMES,
  SOUND_VOLUME_KEYS,
  clampSoundVolume,
  createSoundVolumeMap,
} from './soundMix';
import type {
  AudioContextFactory,
  AudioContextLike,
  AudioEngineOptions,
  AudioOverlayMode,
  DynamicsCompressorNodeLike,
  GainNodeLike,
  GoldenGlowPreset,
  PickupSoundPreset,
  SoundId,
  SoundVolumeKey,
  SoundVolumeMap,
  TimeoutSoundPreset,
} from './types';

interface GoalCheerSideChannel {
  readonly side: GoalVillageSide;
  readonly timelineScratch: GoalVillageCheerTimelineSample;
  activeBurst: boolean;
  lastCycleIndex: number;
  nextClipAtTimelineSec: number;
  lastClipIdx: number;
}

function createGoalCheerSideChannel(side: GoalVillageSide): GoalCheerSideChannel {
  return {
    side,
    timelineScratch: createGoalVillageCheerTimelineSample(),
    activeBurst: false,
    lastCycleIndex: -1,
    nextClipAtTimelineSec: 0,
    lastClipIdx: -1,
  };
}

interface CueBudget {
  readonly cooldownMs: number;
  readonly maxVoices: number;
  readonly durationMs: number;
  lastTriggerMs: number;
  readonly activeUntilMs: number[];
}

function createDefaultAudioContextFactory(): AudioContextFactory {
  return () => {
    if (typeof window === 'undefined') return null;
    const win = window as unknown as {
      AudioContext?: new () => AudioContext;
      webkitAudioContext?: new () => AudioContext;
    };
    const Ctor = win.AudioContext ?? win.webkitAudioContext;
    if (typeof Ctor !== 'function') return null;
    try {
      return new Ctor() as unknown as AudioContextLike;
    } catch {
      return null;
    }
  };
}

function createCueBudget(cooldownMs: number, maxVoices: number, durationMs: number): CueBudget {
  const activeUntilMs: number[] = [];
  for (let i = 0; i < maxVoices; i++) {
    activeUntilMs.push(-Infinity);
  }
  return {
    cooldownMs,
    maxVoices,
    durationMs,
    lastTriggerMs: -Infinity,
    activeUntilMs,
  };
}

const GAIN_EPS = 0.002;
const CLOCK_WARN_THRESHOLD_SEC = 15.0;
const CLOCK_CRIT_THRESHOLD_SEC = 5.0;
const CLOCK_MIN_INTERVAL_REMAINING_SEC = 1.5;
const SKI_LAND_MIN_AIRBORNE_SEC = 0.14;
const SKI_LAND_WIPEOUT_SUPPRESS_MS = 120;
const GOAL_CHEER_CROSSFADE_SEC = 0.25;
const GOAL_CHEER_MIN_CHAIN_TAIL_SEC = 0.40;

/**
 * Dependency-injected Web Audio engine for `skigame`.
 * - Zero singletons, zero `src/sim/` changes, zero hot-loop heap allocations.
 * - Lazy `AudioContext` creation on user gesture (`unlock()`) with iOS silent-buffer unlock
 *   and Safari `'interrupted'` state recovery.
 * - 3-bus mix graph (`skiBus`, `heliBus`, `sfxBus`) -> limiter -> `masterGain` -> destination.
 */
export class AudioEngine {
  private readonly contextFactory: AudioContextFactory;
  private readonly nowMs: () => number;
  private readonly randomFn: () => number;
  private masterVolume: number;
  private readonly soundVolumes: SoundVolumeMap;
  private enabledFanfareIndices: number[] | null = null;
  private readonly unsubscribers: Unsubscribe[] = [];

  private readonly sampleBank: SampleBank;
  private readonly skiSurfaceSynth = new SkiSurfaceSynth();
  private readonly heliRotorSynth = new HeliRotorSynth();
  private readonly sfxSynth = new SfxSynth();

  private ctx: AudioContextLike | null = null;
  private skiBusGain: GainNodeLike | null = null;
  private heliBusGain: GainNodeLike | null = null;
  private sfxBusGain: GainNodeLike | null = null;
  private compressor: DynamicsCompressorNodeLike | null = null;
  private masterGain: GainNodeLike | null = null;

  private muted: boolean;
  private pickupSoundPreset: PickupSoundPreset;
  private goldenGlowPreset: GoldenGlowPreset;
  private timeoutSoundPreset: TimeoutSoundPreset;
  private previewPickupCount = 0;
  private previewDeliveryGeneration = 0;
  private previewFanfareGeneration = 0;
  private previewGoldenGlowGeneration = 0;
  private previewTimeoutGeneration = 0;
  private previewWhiteoutAngelsGeneration = 0;
  private suspended = false;
  private disposed = false;

  // Bus gain dirty caches
  private lastSkiBusGain = 0;
  private lastHeliBusGain = 0;
  private lastMasterGain = -1;

  // Edge detector & clock accumulator state (pure primitives, zero allocs)
  private hasSyncedState = false;
  private lastWorldGeneration = -1;
  private wasPushOffReady = false;
  private wasGrounded = true;
  private airborneSec = 0;
  private cushionTimeSec = 0;
  private prevSkierState: ReadonlySimState['skierState'] = 'skiing';
  private lastWipeoutOrRecoverMs = -Infinity;
  private lastElapsedSec = -1;
  private clockTickAccumSec = 0;
  private lastClockTickIntervalSec = 0;
  private clockTickParity = false;
  private wasAboveClockWarn = false;
  private prevTransitionAngelPhase: ReadonlySimState['campaign']['transition']['angelPhase'] = 'none';

  // Independent Left/Right Goal Stage village M/N cheering schedulers (zero hot-loop heap allocs)
  private readonly goalCheerChannels: readonly [GoalCheerSideChannel, GoalCheerSideChannel] = [
    createGoalCheerSideChannel(-1),
    createGoalCheerSideChannel(1),
  ];
  private readonly goalCheerPlayOutScratch = createGoalCheerPlayOut();
  private inGoalVillageCheer = false;

  // Pre-allocated cooldown & voice cap trackers
  private readonly budgets: Record<Exclude<SoundId, 'ski_glide' | 'ski_carve' | 'heli_rotor'>, CueBudget> = {
    push_off: createCueBudget(250, 1, 240),
    ski_land: createCueBudget(200, 1, 160),
    present_pickup: createCueBudget(45, 3, 280),
    children_cheer: createCueBudget(250, 2, 700),
    golden_glow: createCueBudget(200, 1, 480),
    impact_stumble: createCueBudget(180, 1, 160),
    impact_wipeout: createCueBudget(250, 1, 400),
    chapter_fanfare: createCueBudget(1000, 1, 5200),
    timeout_whiteout: createCueBudget(1000, 1, 2600),
    whiteout_angels: createCueBudget(1000, 1, 5000),
    clock_tick: createCueBudget(0, 2, 40),
  };

  constructor(eventBus: EventBus<SimEventMap>, options: AudioEngineOptions = {}) {
    this.muted = Boolean(options.initialMuted);
    this.pickupSoundPreset = options.initialPickupSoundPreset ?? 'sack_plop';
    this.goldenGlowPreset = options.initialGoldenGlowPreset ?? 'harp_pluck';
    this.timeoutSoundPreset = options.initialTimeoutSoundPreset ?? 'alpine_horn';
    this.masterVolume = safeGain(options.masterVolume ?? 1.0);
    this.soundVolumes = createSoundVolumeMap(options.soundVolumes);
    if (options.enabledFanfareIndices !== undefined) {
      this.setEnabledFanfareIndices(options.enabledFanfareIndices);
    }
    this.contextFactory = options.contextFactory ?? createDefaultAudioContextFactory();
    this.nowMs =
      options.nowMs ??
      (() =>
        typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? performance.now()
          : Date.now());
    this.randomFn = options.randomFn ?? Math.random;
    this.sampleBank = new SampleBank(
      options.sampleManifest,
      options.fetchFn,
      options.handbellSamples,
      options.pickupSamples,
      options.deliveryPaperSamples,
      options.soloCheerSamples,
      options.fanfareSamples,
      options.goldenGlowSamples,
      options.timeoutWhiteoutSamples,
    );

    // Subscribe to SimEventMap — ALWAYS read scratch payload fields synchronously and never retain references
    this.unsubscribers.push(
      eventBus.on('PRESENT_PICKED_UP', (ev) => {
        const presentDefId = ev.presentDefId;
        const carriedCount = ev.carriedCount;
        const isGlowing = ev.isGlowing;
        if (!this.canPlayGameplayCue()) return;
        if (!this.tryAcquireVoice('present_pickup')) return;
        const tierRank = getPresentDef(presentDefId)?.tierRank ?? 1;
        this.sfxSynth.playPresentPickup(
          this.sampleBank,
          this.pickupSoundPreset,
          tierRank,
          carriedCount,
          isGlowing,
          this.currentTimeSec(),
          this.soundVolumes.present_pickup,
        );
      }),
      eventBus.on('PRESENT_DELIVERED', (ev) => {
        const deliveryZoneId = ev.deliveryZoneId;
        const countDelivered = ev.countDelivered;
        if (!this.canPlayGameplayCue()) return;
        if (!this.tryAcquireVoice('children_cheer')) return;
        const childCount = getDeliveryZoneDef(deliveryZoneId)?.childVisuals.length ?? 2;
        this.sfxSynth.playChildrenCheer(
          this.sampleBank,
          deliveryZoneId,
          countDelivered,
          this.currentTimeSec(),
          childCount,
          this.soundVolumes.deliver_paper,
          this.soundVolumes.child_cheer_solo,
          this.soundVolumes.children_cheer_group,
        );
      }),
      eventBus.on('GOLDEN_GLOW_ACTIVATED', () => {
        if (!this.canPlayGameplayCue()) return;
        if (!this.tryAcquireVoice('golden_glow')) return;
        this.sfxSynth.playGoldenGlow(
          this.currentTimeSec(),
          this.soundVolumes.golden_glow,
          this.sampleBank,
          this.goldenGlowPreset,
        );
      }),
      eventBus.on('PLAYER_WIPEOUT', (ev) => {
        const effect = ev.effect;
        this.lastWipeoutOrRecoverMs = this.nowMs();
        if (effect !== 'stumble' && !this.disposed && !this.suspended && this.ctx && this.ctx.state !== 'closed') {
          // Immediately duck ski bus without affecting heliBusGain (even while muted)
          if (this.skiBusGain && this.lastSkiBusGain !== 0) {
            this.lastSkiBusGain = 0;
            setTargetSafe(this.skiBusGain.gain, 0, this.currentTimeSec(), 0.02);
          }
        }
        if (!this.canPlayGameplayCue()) return;
        const now = this.currentTimeSec();
        if (effect === 'stumble') {
          if (!this.tryAcquireVoice('impact_stumble')) return;
          this.sfxSynth.playImpactStumble(now, this.soundVolumes.impact_stumble);
        } else {
          if (!this.tryAcquireVoice('impact_wipeout')) return;
          this.sfxSynth.playImpactWipeout(now, this.soundVolumes.impact_wipeout);
        }
      }),
      eventBus.on('PLAYER_RECOVERED', () => {
        this.lastWipeoutOrRecoverMs = this.nowMs();
      }),
      eventBus.on('GOAL_REACHED', (ev) => {
        const isCampaignFinale = ev.isCampaignFinale;
        if (!this.canPlayGameplayCue()) return;
        const durMs =
          this.sampleBank.getFanfareCount() > 0 ? 7000 : isCampaignFinale ? 6600 : 5200;
        if (!this.tryAcquireVoice('chapter_fanfare', durMs)) return;
        this.sfxSynth.playChapterFanfare(
          this.sampleBank,
          isCampaignFinale,
          this.currentTimeSec(),
          undefined,
          this.soundVolumes.chapter_fanfare,
          this.enabledFanfareIndices,
        );
      }),
      eventBus.on('LEVEL_TIMED_OUT', () => {
        if (!this.canPlayGameplayCue()) return;
        if (!this.tryAcquireVoice('timeout_whiteout')) return;
        this.sfxSynth.playTimeoutWhiteout(
          this.currentTimeSec(),
          this.soundVolumes.timeout_whiteout,
          this.sampleBank,
          this.timeoutSoundPreset,
        );
      }),
      eventBus.on('LEVEL_CREVASSE_FALL', () => {
        if (!this.canPlayGameplayCue()) return;
        if (!this.tryAcquireVoice('timeout_whiteout')) return;
        this.sfxSynth.playTimeoutWhiteout(
          this.currentTimeSec(),
          this.soundVolumes.timeout_whiteout,
          this.sampleBank,
          this.timeoutSoundPreset,
        );
      }),
    );
  }

  /**
   * Lazily constructs the Web Audio graph inside a user gesture, performs iOS silent-buffer unlock,
   * starts persistent silent loops, and kicks off non-blocking sample preloading.
   */
  unlock(): void {
    if (this.disposed) return;

    if (!this.ctx) {
      const ctx = this.contextFactory();
      if (!ctx) return;

      const skiBusGain = ctx.createGain();
      skiBusGain.gain.value = 0;

      const heliBusGain = ctx.createGain();
      heliBusGain.gain.value = 0;

      const sfxBusGain = ctx.createGain();
      sfxBusGain.gain.value = 1;

      const masterGain = ctx.createGain();
      const initialMaster = this.muted || this.suspended ? 0 : this.masterVolume;
      masterGain.gain.value = initialMaster;
      masterGain.connect(ctx.destination);

      let mixTarget: GainNodeLike | DynamicsCompressorNodeLike = masterGain;
      let compressor: DynamicsCompressorNodeLike | null = null;
      if (typeof ctx.createDynamicsCompressor === 'function') {
        compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -8;
        compressor.knee.value = 12;
        compressor.ratio.value = 6;
        compressor.attack.value = 0.003;
        compressor.release.value = 0.15;
        compressor.connect(masterGain);
        mixTarget = compressor;
      }

      skiBusGain.connect(mixTarget);
      heliBusGain.connect(mixTarget);
      sfxBusGain.connect(mixTarget);

      this.ctx = ctx;
      this.skiBusGain = skiBusGain;
      this.heliBusGain = heliBusGain;
      this.sfxBusGain = sfxBusGain;
      this.compressor = compressor;
      this.masterGain = masterGain;
      this.lastSkiBusGain = 0;
      this.lastHeliBusGain = 0;
      this.lastMasterGain = initialMaster;

      // Auto-recover from Safari 'interrupted' state when returning to foreground
      ctx.onstatechange = () => {
        if (this.disposed || this.suspended || !this.ctx) return;
        if (this.ctx.state === 'interrupted') {
          void this.ctx.resume().catch(() => {});
        }
      };

      // 1-sample silent buffer unlock for iOS WebKit
      try {
        const silentBuf = ctx.createBuffer(1, 1, ctx.sampleRate || 44100);
        const unlockSrc = ctx.createBufferSource();
        unlockSrc.buffer = silentBuf;
        unlockSrc.loop = false;
        unlockSrc.connect(masterGain);
        unlockSrc.start(0);
      } catch {
        // Ignore silent unlock failure on non-standard contexts
      }

      this.skiSurfaceSynth.init(ctx, skiBusGain);
      this.heliRotorSynth.init(ctx, heliBusGain);
      this.sfxSynth.init(ctx, sfxBusGain);
      this.sampleBank.preload(ctx);
    }

    if (!this.suspended && this.ctx.state !== 'closed') {
      if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
        void this.ctx.resume().catch(() => {});
      }
      this.syncMasterGain(this.currentTimeSec());
    }
  }

  needsGestureUnlock(): boolean {
    return !this.disposed && (this.ctx === null || this.ctx.state !== 'running');
  }

  isMuted(): boolean {
    return this.muted;
  }

  getPickupSoundPreset(): PickupSoundPreset {
    return this.pickupSoundPreset;
  }

  setPickupSoundPreset(preset: PickupSoundPreset): void {
    this.pickupSoundPreset = preset;
  }

  getGoldenGlowPreset(): GoldenGlowPreset {
    return this.goldenGlowPreset;
  }

  setGoldenGlowPreset(preset: GoldenGlowPreset): void {
    this.goldenGlowPreset = preset;
  }

  getTimeoutSoundPreset(): TimeoutSoundPreset {
    return this.timeoutSoundPreset;
  }

  setTimeoutSoundPreset(preset: TimeoutSoundPreset): void {
    this.timeoutSoundPreset = preset;
  }

  getSoundVolume(key: SoundVolumeKey): number {
    return this.soundVolumes[key];
  }

  setSoundVolume(key: SoundVolumeKey, volumeMul: number): void {
    this.soundVolumes[key] = clampSoundVolume(volumeMul);
  }

  getSoundVolumes(): Readonly<SoundVolumeMap> {
    return { ...this.soundVolumes };
  }

  resetSoundVolumes(): void {
    for (let i = 0; i < SOUND_VOLUME_KEYS.length; i++) {
      const key = SOUND_VOLUME_KEYS[i]!;
      this.soundVolumes[key] = DEFAULT_SOUND_VOLUMES[key];
    }
  }

  getMasterVolume(): number {
    return this.masterVolume;
  }

  setMasterVolume(volume: number): void {
    this.masterVolume = safeGain(volume);
    if (this.ctx && !this.suspended && this.ctx.state !== 'closed') {
      this.syncMasterGain(this.currentTimeSec());
    }
  }

  setEnabledFanfareIndices(indices: readonly number[] | null): void {
    if (!indices || indices.length === 0) {
      this.enabledFanfareIndices = null;
      return;
    }
    const clean: number[] = [];
    for (let i = 0; i < indices.length; i++) {
      const n = indices[i];
      if (typeof n === 'number' && Number.isFinite(n) && n >= 0) {
        const floored = Math.floor(n);
        if (!clean.includes(floored)) {
          clean.push(floored);
        }
      }
    }
    this.enabledFanfareIndices = clean.length > 0 ? clean : null;
  }

  private ensureUnlockedForPreview(): boolean {
    if (this.disposed) return false;
    if (!this.ctx) {
      this.unlock();
    }
    if (
      this.disposed ||
      this.suspended ||
      this.muted ||
      !this.ctx ||
      this.ctx.state === 'closed'
    ) {
      return false;
    }
    if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
      void this.ctx.resume().catch(() => {});
    }
    return true;
  }

  previewPushOff(): void {
    if (!this.ensureUnlockedForPreview()) return;
    this.clearVoiceSlots('push_off');
    if (!this.tryAcquireVoice('push_off')) return;
    this.sfxSynth.playPushOff(this.currentTimeSec(), this.soundVolumes.push_off);
  }

  previewSkiLand(speed = 18, surfaceType: SurfaceType = 'packed'): void {
    if (!this.ensureUnlockedForPreview()) return;
    this.clearVoiceSlots('ski_land');
    if (!this.tryAcquireVoice('ski_land')) return;
    this.sfxSynth.playSkiLand(speed, surfaceType, this.currentTimeSec(), this.soundVolumes.ski_land);
  }

  previewImpactStumble(): void {
    if (!this.ensureUnlockedForPreview()) return;
    this.clearVoiceSlots('impact_stumble');
    if (!this.tryAcquireVoice('impact_stumble')) return;
    this.sfxSynth.playImpactStumble(this.currentTimeSec(), this.soundVolumes.impact_stumble);
  }

  previewImpactWipeout(): void {
    if (!this.ensureUnlockedForPreview()) return;
    this.clearVoiceSlots('impact_wipeout');
    if (!this.tryAcquireVoice('impact_wipeout')) return;
    this.sfxSynth.playImpactWipeout(this.currentTimeSec(), this.soundVolumes.impact_wipeout);
  }

  previewGoldenGlow(presetOverride?: GoldenGlowPreset): void {
    if (!this.ensureUnlockedForPreview()) return;
    const preset = presetOverride ?? this.goldenGlowPreset;
    const gen = ++this.previewGoldenGlowGeneration;
    this.sfxSynth.stopGoldenGlowCues(this.currentTimeSec());
    this.clearVoiceSlots('golden_glow');

    const playNow = (): void => {
      if (gen !== this.previewGoldenGlowGeneration || !this.canPlayGameplayCue()) return;
      if (!this.tryAcquireVoice('golden_glow')) return;
      this.sfxSynth.playGoldenGlow(
        this.currentTimeSec(),
        this.soundVolumes.golden_glow,
        this.sampleBank,
        preset,
      );
    };

    if (preset !== 'synth' && !this.sampleBank.isReady()) {
      void this.sampleBank.whenReady().then(playNow);
      return;
    }
    playNow();
  }

  previewClockTick(urgency01 = 0.5, isTock = false): void {
    if (!this.ensureUnlockedForPreview()) return;
    this.clearVoiceSlots('clock_tick');
    if (!this.tryAcquireVoice('clock_tick')) return;
    this.sfxSynth.playClockTick(
      urgency01,
      isTock,
      this.currentTimeSec(),
      this.soundVolumes.clock_tick,
    );
  }

  previewTimeoutWhiteout(presetOverride?: TimeoutSoundPreset): void {
    if (!this.ensureUnlockedForPreview()) return;
    const preset = presetOverride ?? this.timeoutSoundPreset;
    const gen = ++this.previewTimeoutGeneration;
    this.sfxSynth.stopTimeoutCues(this.currentTimeSec());
    this.clearVoiceSlots('timeout_whiteout');

    const playNow = (): void => {
      if (gen !== this.previewTimeoutGeneration || !this.canPlayGameplayCue()) return;
      if (!this.tryAcquireVoice('timeout_whiteout')) return;
      this.sfxSynth.playTimeoutWhiteout(
        this.currentTimeSec(),
        this.soundVolumes.timeout_whiteout,
        this.sampleBank,
        preset,
      );
    };

    if (preset !== 'synth' && !this.sampleBank.isReady()) {
      void this.sampleBank.whenReady().then(playNow);
      return;
    }
    playNow();
  }

  previewWhiteoutAngels(): void {
    if (!this.ensureUnlockedForPreview()) return;
    const gen = ++this.previewWhiteoutAngelsGeneration;
    this.sfxSynth.stopWhiteoutAngelsCues(this.currentTimeSec());
    this.clearVoiceSlots('whiteout_angels');

    const playNow = (): void => {
      if (gen !== this.previewWhiteoutAngelsGeneration || !this.canPlayGameplayCue()) return;
      if (!this.tryAcquireVoice('whiteout_angels')) return;
      this.sfxSynth.playWhiteoutAngels(
        this.currentTimeSec(),
        this.soundVolumes.whiteout_angels,
        this.sampleBank,
      );
    };

    if (!this.sampleBank.isReady()) {
      void this.sampleBank.whenReady().then(playNow);
      return;
    }
    playNow();
  }

  previewTimeoutSequence(): void {
    if (!this.ensureUnlockedForPreview()) return;
    const preset = this.timeoutSoundPreset;
    const timeoutGen = ++this.previewTimeoutGeneration;
    const angelsGen = ++this.previewWhiteoutAngelsGeneration;
    const now0 = this.currentTimeSec();
    this.sfxSynth.stopTimeoutCues(now0);
    this.sfxSynth.stopWhiteoutAngelsCues(now0);
    this.clearVoiceSlots('timeout_whiteout');
    this.clearVoiceSlots('whiteout_angels');

    const playNow = (): void => {
      if (
        timeoutGen !== this.previewTimeoutGeneration ||
        angelsGen !== this.previewWhiteoutAngelsGeneration ||
        !this.canPlayGameplayCue()
      ) {
        return;
      }
      if (!this.tryAcquireVoice('timeout_whiteout')) return;
      if (!this.tryAcquireVoice('whiteout_angels')) return;
      const t0 = this.currentTimeSec();
      this.sfxSynth.playTimeoutWhiteout(
        t0,
        this.soundVolumes.timeout_whiteout,
        this.sampleBank,
        preset,
      );
      this.sfxSynth.playWhiteoutAngels(
        t0,
        this.soundVolumes.whiteout_angels,
        this.sampleBank,
        LEVEL_TRANSITION_TUNING.timeoutClosingSec,
      );
    };

    if (!this.sampleBank.isReady()) {
      void this.sampleBank.whenReady().then(playNow);
      return;
    }
    playNow();
  }

  previewPresentPickup(isGlowing = false, variantOverride?: number): void {
    if (!this.ensureUnlockedForPreview()) return;
    this.clearVoiceSlots('present_pickup');
    if (!this.tryAcquireVoice('present_pickup')) return;
    this.previewPickupCount = (this.previewPickupCount % 6) + 1;
    this.sfxSynth.playPresentPickup(
      this.sampleBank,
      this.pickupSoundPreset,
      isGlowing ? 4 : 2,
      this.previewPickupCount,
      isGlowing,
      this.currentTimeSec(),
      this.soundVolumes.present_pickup,
      variantOverride,
    );
  }

  previewPresentDelivery(
    countDelivered = 4,
    childCount = 2,
    mode: 'both' | 'paper' | 'cheer' = 'both',
    clipIndex?: number,
  ): void {
    if (!this.ensureUnlockedForPreview()) return;
    const gen = ++this.previewDeliveryGeneration;
    this.sfxSynth.stopDeliveryCues(this.currentTimeSec());
    this.clearVoiceSlots('children_cheer');

    const playNow = (): void => {
      if (gen !== this.previewDeliveryGeneration || !this.canPlayGameplayCue()) return;
      if (!this.tryAcquireVoice('children_cheer')) return;
      const paperVol = mode === 'cheer' ? 0 : this.soundVolumes.deliver_paper;
      const soloVol = mode === 'paper' ? 0 : this.soundVolumes.child_cheer_solo;
      const groupVol = mode === 'paper' ? 0 : this.soundVolumes.children_cheer_group;
      this.sfxSynth.playChildrenCheer(
        this.sampleBank,
        childCount <= 1 ? 'child_solo' : 'village_plaza',
        countDelivered,
        this.currentTimeSec(),
        childCount,
        paperVol,
        soloVol,
        groupVol,
        clipIndex,
      );
    };

    if (!this.sampleBank.isReady()) {
      void this.sampleBank.whenReady().then(playNow);
      return;
    }
    playNow();
  }

  previewChapterFanfare(variantIndex?: number): void {
    if (!this.ensureUnlockedForPreview()) return;
    const gen = ++this.previewFanfareGeneration;
    this.sfxSynth.stopFanfareCues(this.currentTimeSec());
    this.clearVoiceSlots('chapter_fanfare');

    const playNow = (): void => {
      if (gen !== this.previewFanfareGeneration || !this.canPlayGameplayCue()) return;
      if (!this.tryAcquireVoice('chapter_fanfare', 7000)) return;
      this.sfxSynth.playChapterFanfare(
        this.sampleBank,
        false,
        this.currentTimeSec(),
        variantIndex,
        this.soundVolumes.chapter_fanfare,
        this.enabledFanfareIndices,
      );
    };

    if (!this.sampleBank.isReady()) {
      void this.sampleBank.whenReady().then(playNow);
      return;
    }
    playNow();
  }

  stopAllPreviews(): void {
    this.previewDeliveryGeneration++;
    this.previewFanfareGeneration++;
    this.previewGoldenGlowGeneration++;
    this.previewTimeoutGeneration++;
    this.previewWhiteoutAngelsGeneration++;
    this.clearVoiceSlots('children_cheer');
    this.clearVoiceSlots('chapter_fanfare');
    this.clearVoiceSlots('golden_glow');
    this.clearVoiceSlots('timeout_whiteout');
    this.clearVoiceSlots('whiteout_angels');
    if (this.ctx && this.ctx.state !== 'closed') {
      const now = this.currentTimeSec();
      this.skiSurfaceSynth.silence(now);
      this.heliRotorSynth.silence(now);
      this.sfxSynth.stopLongCues(now);
    }
  }

  setMuted(muted: boolean): void {
    const next = Boolean(muted);
    if (next === this.muted) return;
    this.muted = next;
    if (next && this.inGoalVillageCheer) {
      this.stopAndResetGoalVillageCheer();
    }
    if (this.ctx && !this.suspended && this.ctx.state !== 'closed') {
      this.syncMasterGain(this.currentTimeSec());
    }
  }

  setSuspended(suspended: boolean): void {
    if (this.disposed) return;
    const next = Boolean(suspended);
    this.suspended = next;
    if (next && this.inGoalVillageCheer) {
      this.stopAndResetGoalVillageCheer();
    }
    if (!this.ctx || this.ctx.state === 'closed') return;

    const now = this.currentTimeSec();
    if (next) {
      if (this.masterGain && this.lastMasterGain !== 0) {
        this.lastMasterGain = 0;
        setTargetSafe(this.masterGain.gain, 0, now, 0.015);
      }
      void this.ctx.suspend().catch(() => {});
    } else {
      if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
        void this.ctx.resume().catch(() => {});
      }
      this.syncMasterGain(now);
    }
  }

  resetRunState(worldGeneration?: number): void {
    this.previewDeliveryGeneration++;
    this.previewFanfareGeneration++;
    this.previewGoldenGlowGeneration++;
    this.previewTimeoutGeneration++;
    this.previewWhiteoutAngelsGeneration++;
    this.lastWorldGeneration = worldGeneration ?? -1;
    this.hasSyncedState = false;
    this.wasPushOffReady = false;
    this.wasGrounded = true;
    this.airborneSec = 0;
    this.cushionTimeSec = 0;
    this.prevSkierState = 'skiing';
    this.lastWipeoutOrRecoverMs = -Infinity;
    this.lastElapsedSec = -1;
    this.clockTickAccumSec = 0;
    this.lastClockTickIntervalSec = 0;
    this.clockTickParity = false;
    this.wasAboveClockWarn = false;
    this.prevTransitionAngelPhase = 'none';
    this.stopAndResetGoalVillageCheer();

    this.clearVoiceSlots('children_cheer');
    this.clearVoiceSlots('chapter_fanfare');
    this.clearVoiceSlots('golden_glow');
    this.clearVoiceSlots('timeout_whiteout');
    this.clearVoiceSlots('whiteout_angels');

    if (this.ctx && this.ctx.state !== 'closed') {
      const now = this.currentTimeSec();
      this.skiSurfaceSynth.silence(now);
      this.heliRotorSynth.silence(now);
      this.sfxSynth.stopLongCues(now);
      if (this.skiBusGain && this.lastSkiBusGain !== 0) {
        this.lastSkiBusGain = 0;
        setTargetSafe(this.skiBusGain.gain, 0, now, 0.02);
      }
      if (this.heliBusGain && this.lastHeliBusGain !== 0) {
        this.lastHeliBusGain = 0;
        setTargetSafe(this.heliBusGain.gain, 0, now, 0.03);
      }
    }
  }

  private resetForTimeoutWorldSwap(simState: ReadonlySimState): void {
    this.lastWorldGeneration = simState.worldGeneration;
    this.wasPushOffReady = simState.pushOff.ready;
    this.wasGrounded = simState.currSkier.grounded;
    this.airborneSec = 0;
    this.cushionTimeSec = 0;
    this.prevSkierState = simState.skierState;
    this.lastElapsedSec = simState.elapsedSec;
    this.clockTickAccumSec = 0;
    this.lastClockTickIntervalSec = 0;
    this.clockTickParity = false;
    this.wasAboveClockWarn = simState.timeRemainingSec > CLOCK_WARN_THRESHOLD_SEC;
    this.stopAndResetGoalVillageCheer();

    if (this.ctx && this.ctx.state !== 'closed') {
      const now = this.currentTimeSec();
      this.skiSurfaceSynth.silence(now);
      this.heliRotorSynth.silence(now);
      if (this.skiBusGain && this.lastSkiBusGain !== 0) {
        this.lastSkiBusGain = 0;
        setTargetSafe(this.skiBusGain.gain, 0, now, 0.02);
      }
      if (this.heliBusGain && this.lastHeliBusGain !== 0) {
        this.lastHeliBusGain = 0;
        setTargetSafe(this.heliBusGain.gain, 0, now, 0.03);
      }
    }
  }

  /**
   * Synchronizes continuous snow/helicopter loops, bus ducking, zero-sim-change edge detectors
   * (`push_off`, `ski_land`, `whiteout_angels`), and escalating `clock_tick` accumulator with zero heap allocations.
   */
  sync(simState: ReadonlySimState, overlayMode: AudioOverlayMode, frameDtSec: number): void {
    if (this.disposed) return;

    const dt = Number.isFinite(frameDtSec) && frameDtSec > 0 ? Math.min(frameDtSec, 0.25) : 0;

    // Auto-detect worldGeneration reset (preserve fading Alpine Horn across timeout world swap)
    if (this.hasSyncedState && simState.worldGeneration !== this.lastWorldGeneration) {
      const tr = simState.campaign.transition;
      const isTimeoutWorldSwap =
        tr.active &&
        tr.theme === 'whiteout_angels' &&
        (tr.kind === 'timeout' || tr.kind === 'crevasse');
      if (isTimeoutWorldSwap) {
        this.resetForTimeoutWorldSwap(simState);
      } else {
        this.resetRunState(simState.worldGeneration);
      }
    }

    const isPlayingActive = overlayMode === 'playing' && !simState.paused;
    const skiAllowedState =
      simState.skierState === 'skiing' || simState.skierState === 'recovering';

    // Update buses and continuous synths when AudioContext is active
    const ctxReady = Boolean(this.ctx && this.ctx.state !== 'closed');
    if (ctxReady && this.ctx) {
      const now = this.currentTimeSec();
      const targetSkiBus = isPlayingActive && skiAllowedState ? 1.0 : 0.0;
      const skiTau = !isPlayingActive ? 0.03 : !skiAllowedState ? 0.02 : 0.025;
      if (this.skiBusGain && Math.abs(targetSkiBus - this.lastSkiBusGain) > GAIN_EPS) {
        this.lastSkiBusGain = targetSkiBus;
        setTargetSafe(this.skiBusGain.gain, targetSkiBus, now, skiTau);
      }

      const targetHeliBus = isPlayingActive ? 1.0 : 0.0;
      if (this.heliBusGain && Math.abs(targetHeliBus - this.lastHeliBusGain) > GAIN_EPS) {
        this.lastHeliBusGain = targetHeliBus;
        setTargetSafe(this.heliBusGain.gain, targetHeliBus, now, 0.03);
      }

      this.skiSurfaceSynth.sync(
        simState,
        overlayMode,
        now,
        this.soundVolumes.ski_glide,
        this.soundVolumes.ski_carve,
      );
      this.heliRotorSynth.sync(simState, overlayMode, now, this.soundVolumes.heli_rotor);
    }

    // Prime edge detector baselines on the very first sync after init or reset
    if (!this.hasSyncedState) {
      this.hasSyncedState = true;
      this.lastWorldGeneration = simState.worldGeneration;
      this.wasPushOffReady = simState.pushOff.ready;
      this.wasGrounded = simState.currSkier.grounded;
      this.airborneSec = 0;
      this.cushionTimeSec = 0;
      this.prevSkierState = simState.skierState;
      this.lastElapsedSec = simState.elapsedSec;
      this.clockTickAccumSec = 0;
      this.lastClockTickIntervalSec = 0;
      this.clockTickParity = false;
      this.wasAboveClockWarn = simState.timeRemainingSec > CLOCK_WARN_THRESHOLD_SEC;
      this.stopAndResetGoalVillageCheer();
      this.prevTransitionAngelPhase = simState.campaign.transition.angelPhase;
      return;
    }

    // Pause / cover / start / gameover: reset clock accumulator & parity so unpausing never double-ticks
    if (!isPlayingActive) {
      if (this.inGoalVillageCheer) {
        this.stopAndResetGoalVillageCheer();
      }
      this.clockTickAccumSec = 0;
      this.lastClockTickIntervalSec = 0;
      this.clockTickParity = false;
      this.lastElapsedSec = simState.elapsedSec;
      this.wasAboveClockWarn = simState.timeRemainingSec > CLOCK_WARN_THRESHOLD_SEC;
      this.wasPushOffReady = simState.pushOff.ready;
      this.wasGrounded = simState.currSkier.grounded;
      this.prevSkierState = simState.skierState;
      return;
    }

    const curr = simState.currSkier;
    const speed = Number.isFinite(curr.speed) ? curr.speed : 0;

    // 1. push_off edge detector
    if (
      this.wasPushOffReady &&
      !simState.pushOff.ready &&
      simState.skierState === 'skiing' &&
      speed > 0.5 &&
      this.canPlayGameplayCue() &&
      this.tryAcquireVoice('push_off')
    ) {
      this.sfxSynth.playPushOff(this.currentTimeSec(), this.soundVolumes.push_off);
    }

    // 2. ski_land edge detector with bounded hold-through-cushion (preserves soft powder landings
    //    while expiring prolonged partial-contact skims >= 0.25 s and guarding NaN/negative dt).
    const inWhiteoutAngels =
      simState.campaign.transition.active &&
      simState.campaign.transition.theme === 'whiteout_angels';
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    const cw = clampFinite(curr.contactWeight, 0, 1, curr.grounded ? 1 : 0);

    if (!curr.grounded) {
      if (simState.skierState === 'skiing' && !inWhiteoutAngels) {
        if (cw < 0.15) {
          this.airborneSec += safeDt;
          this.cushionTimeSec = 0;
        } else {
          this.cushionTimeSec += safeDt;
          if (this.cushionTimeSec >= 0.25) {
            this.airborneSec = 0;
          }
        }
      } else {
        this.airborneSec = 0;
        this.cushionTimeSec = 0;
      }
    } else {
      if (
        !this.wasGrounded &&
        this.airborneSec >= SKI_LAND_MIN_AIRBORNE_SEC &&
        !inWhiteoutAngels &&
        this.prevSkierState === 'skiing' &&
        simState.skierState === 'skiing' &&
        this.nowMs() - this.lastWipeoutOrRecoverMs > SKI_LAND_WIPEOUT_SUPPRESS_MS &&
        this.canPlayGameplayCue() &&
        this.tryAcquireVoice('ski_land')
      ) {
        this.sfxSynth.playSkiLand(
          speed,
          simState.surfaceSample.surfaceType,
          this.currentTimeSec(),
          this.soundVolumes.ski_land,
        );
      }
      this.airborneSec = 0;
      this.cushionTimeSec = 0;
    }

    // 3. Escalating clock_tick accumulator driven by clamped sim-time delta
    const rawDeltaSim =
      this.lastElapsedSec >= 0 ? simState.elapsedSec - this.lastElapsedSec : 0;
    const deltaSimSec = Number.isFinite(rawDeltaSim) ? clamp(rawDeltaSim, 0, 0.1) : 0;
    this.lastElapsedSec = simState.elapsedSec;

    const timeRem = simState.timeRemainingSec;
    const clockTickEligible =
      !simState.gameOver &&
      simState.clockEnabled &&
      simState.clockDrainRate > 0 &&
      !simState.campaign.inGoalStage &&
      Number.isFinite(timeRem) &&
      timeRem > 0 &&
      timeRem <= CLOCK_WARN_THRESHOLD_SEC;

    if (!clockTickEligible) {
      if (Number.isFinite(timeRem) && timeRem > CLOCK_WARN_THRESHOLD_SEC) {
        this.wasAboveClockWarn = true;
      }
      this.clockTickAccumSec = 0;
      this.lastClockTickIntervalSec = 0;
      this.clockTickParity = false;
    } else {
      let intervalSec = 1.0;
      if (timeRem <= CLOCK_CRIT_THRESHOLD_SEC) {
        const critT = clamp(
          (CLOCK_CRIT_THRESHOLD_SEC - timeRem) /
            (CLOCK_CRIT_THRESHOLD_SEC - CLOCK_MIN_INTERVAL_REMAINING_SEC),
          0,
          1,
        );
        intervalSec = lerp(0.5, 0.25, critT);
      }

      if (this.wasAboveClockWarn) {
        // Crossing downward from > 15.0s to <= 15.0s fires immediately
        this.wasAboveClockWarn = false;
        this.clockTickAccumSec = intervalSec;
      } else {
        this.clockTickAccumSec += deltaSimSec;
      }

      // Emit at most 1 tick per sync(); reset overshoot on 2x cadence step at 5.0s and clamp residual
      if (this.clockTickAccumSec + 1e-6 >= intervalSec) {
        if (this.lastClockTickIntervalSec > 0 && intervalSec < this.lastClockTickIntervalSec * 0.85) {
          this.clockTickAccumSec = 0;
        } else {
          this.clockTickAccumSec = clamp(
            this.clockTickAccumSec - intervalSec,
            0,
            intervalSec * 0.25,
          );
        }
        const urgency01 = clamp(
          (CLOCK_WARN_THRESHOLD_SEC - timeRem) / CLOCK_WARN_THRESHOLD_SEC,
          0,
          1,
        );
        if (this.canPlayGameplayCue() && this.tryAcquireVoice('clock_tick')) {
          this.sfxSynth.playClockTick(
            urgency01,
            this.clockTickParity,
            this.currentTimeSec(),
            this.soundVolumes.clock_tick,
          );
        }
        this.clockTickParity = !this.clockTickParity;
      }
      this.lastClockTickIntervalSec = intervalSec;
    }

    const tr = simState.campaign.transition;
    const angelPhase = tr.angelPhase;
    if (
      this.prevTransitionAngelPhase === 'none' &&
      angelPhase === 'descending' &&
      tr.active &&
      tr.theme === 'whiteout_angels'
    ) {
      if (this.canPlayGameplayCue() && this.tryAcquireVoice('whiteout_angels')) {
        this.sfxSynth.playWhiteoutAngels(
          this.currentTimeSec(),
          this.soundVolumes.whiteout_angels,
          this.sampleBank,
        );
      }
    } else if (this.prevTransitionAngelPhase !== 'none' && angelPhase === 'none') {
      if (this.ctx && this.ctx.state !== 'closed') {
        this.sfxSynth.stopWhiteoutAngelsCues(this.currentTimeSec());
      }
      this.clearVoiceSlots('whiteout_angels');
    }
    this.prevTransitionAngelPhase = angelPhase;

    // 4. Independent Left/Right Goal Stage village cheering on shared per-side M/N timelines
    const inGoalStage = Boolean(simState.campaign.active && simState.campaign.inGoalStage);
    if (!inGoalStage) {
      if (this.inGoalVillageCheer) {
        this.stopAndResetGoalVillageCheer();
      }
    } else {
      this.inGoalVillageCheer = true;
      const overallCheerRatio = computeGoalVillageCheerRatio(
        simState.campaign.levelScore,
        simState.campaign.levelMaxScore,
        simState.campaign.levelNumber,
      );
      const sideCheerRatio = computeGoalVillageSideCheerRatio(
        simState.campaign.levelScore,
        simState.campaign.levelMaxScore,
        simState.campaign.levelNumber,
      );
      const clipCount = this.sampleBank.getBufferCount('children_cheer');
      if (
        sideCheerRatio <= 0 ||
        !this.canPlayGameplayCue() ||
        clipCount <= 0 ||
        this.soundVolumes.children_cheer_group <= 0
      ) {
        for (let c = 0; c < 2; c++) {
          const ch = this.goalCheerChannels[c]!;
          if (ch.activeBurst) {
            if (this.ctx && this.ctx.state !== 'closed') {
              this.sfxSynth.stopGoalVillageCheerCues(this.currentTimeSec(), ch.side);
            }
            ch.activeBurst = false;
            ch.lastCycleIndex = -1;
            ch.nextClipAtTimelineSec = 0;
          }
        }
      } else {
        for (let c = 0; c < 2; c++) {
          const ch = this.goalCheerChannels[c]!;
          const otherCh = this.goalCheerChannels[1 - c]!;
          const sample = sampleGoalVillageCheerTimeline(
            simState.campaign.goalStageElapsedSec,
            simState.campaign.goalStageSeed,
            sideCheerRatio,
            ch.timelineScratch,
            ch.side,
          );
          if (!sample.active) {
            if (ch.activeBurst) {
              if (this.ctx && this.ctx.state !== 'closed') {
                this.sfxSynth.stopGoalVillageCheerCues(this.currentTimeSec(), ch.side);
              }
              ch.activeBurst = false;
              ch.nextClipAtTimelineSec = 0;
            }
          } else {
            const startedNewBurst = sample.continuous
              ? !ch.activeBurst
              : !ch.activeBurst || sample.cycleIndex !== ch.lastCycleIndex;
            const dueForChain =
              !startedNewBurst &&
              sample.timelineElapsedSec + 1e-6 >= ch.nextClipAtTimelineSec;
            const remainingM = sample.remainingActiveSec;
            const shouldPlay = startedNewBurst
              ? sample.continuous || remainingM >= 0.25
              : dueForChain && (sample.continuous || remainingM >= GOAL_CHEER_MIN_CHAIN_TAIL_SEC);

            if (shouldPlay) {
              let chosenIdx = Math.floor(clamp(this.randomFn(), 0, 0.999999) * clipCount);
              for (let tries = 0; tries < clipCount; tries++) {
                const clashesSelf = clipCount > 1 && chosenIdx === ch.lastClipIdx;
                const clashesOther =
                  clipCount > 2 && otherCh.activeBurst && chosenIdx === otherCh.lastClipIdx;
                if (!clashesSelf && !clashesOther) break;
                chosenIdx = (chosenIdx + 1) % clipCount;
              }
              const played = this.sfxSynth.playGoalVillageCheer(
                this.sampleBank,
                overallCheerRatio,
                this.currentTimeSec(),
                remainingM,
                this.soundVolumes.children_cheer_group,
                chosenIdx,
                this.randomFn,
                !startedNewBurst,
                sample.continuous,
                ch.side,
                this.goalCheerPlayOutScratch,
              );
              if (played) {
                ch.lastClipIdx = this.goalCheerPlayOutScratch.clipIndex;
                ch.activeBurst = true;
                ch.lastCycleIndex = sample.cycleIndex;
                ch.nextClipAtTimelineSec =
                  sample.timelineElapsedSec +
                  Math.max(0.2, this.goalCheerPlayOutScratch.durationSec - GOAL_CHEER_CROSSFADE_SEC);
              }
            } else if (startedNewBurst) {
              ch.activeBurst = true;
              ch.lastCycleIndex = sample.cycleIndex;
              ch.nextClipAtTimelineSec = sample.timelineElapsedSec + remainingM + 0.05;
            }
          }
        }
      }
    }

    this.wasPushOffReady = simState.pushOff.ready;
    this.wasGrounded = curr.grounded;
    this.prevSkierState = simState.skierState;
  }

  /** Test/diagnostic helper resolving once optional sample preloading finishes. */
  whenSamplesReady(): Promise<void> {
    return this.sampleBank.whenReady();
  }

  private stopAndResetGoalVillageCheer(): void {
    this.inGoalVillageCheer = false;
    for (let c = 0; c < 2; c++) {
      const ch = this.goalCheerChannels[c]!;
      ch.activeBurst = false;
      ch.lastCycleIndex = -1;
      ch.nextClipAtTimelineSec = 0;
    }
    if (this.ctx && this.ctx.state !== 'closed') {
      this.sfxSynth.stopGoalVillageCheerCues(this.currentTimeSec());
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.previewDeliveryGeneration++;
    this.previewFanfareGeneration++;
    this.previewGoldenGlowGeneration++;
    this.previewTimeoutGeneration++;
    this.previewWhiteoutAngelsGeneration++;

    for (let i = 0; i < this.unsubscribers.length; i++) {
      this.unsubscribers[i]!();
    }
    this.unsubscribers.length = 0;

    this.skiSurfaceSynth.dispose();
    this.heliRotorSynth.dispose();
    this.sfxSynth.dispose();
    this.sampleBank.dispose();

    const ctx = this.ctx;
    this.ctx = null;
    safeDisconnect(this.skiBusGain);
    safeDisconnect(this.heliBusGain);
    safeDisconnect(this.sfxBusGain);
    safeDisconnect(this.compressor);
    safeDisconnect(this.masterGain);
    this.skiBusGain = null;
    this.heliBusGain = null;
    this.sfxBusGain = null;
    this.compressor = null;
    this.masterGain = null;

    if (ctx) {
      ctx.onstatechange = null;
      if (ctx.state !== 'closed') {
        void ctx.close().catch(() => {});
      }
    }
  }

  private canPlayGameplayCue(): boolean {
    return (
      !this.disposed &&
      !this.suspended &&
      !this.muted &&
      this.ctx !== null &&
      this.ctx.state !== 'closed'
    );
  }

  private currentTimeSec(): number {
    return this.ctx ? safeTime(this.ctx.currentTime) : 0;
  }

  private syncMasterGain(nowSec: number): void {
    if (!this.masterGain) return;
    const target = this.muted || this.suspended ? 0 : this.masterVolume;
    if (Math.abs(target - this.lastMasterGain) > GAIN_EPS) {
      this.lastMasterGain = target;
      setTargetSafe(this.masterGain.gain, target, nowSec, 0.015);
    }
  }

  private tryAcquireVoice(
    id: Exclude<SoundId, 'ski_glide' | 'ski_carve' | 'heli_rotor'>,
    overrideDurationMs?: number,
  ): boolean {
    const budget = this.budgets[id];
    const now = this.nowMs();
    if (budget.cooldownMs > 0 && now - budget.lastTriggerMs < budget.cooldownMs) {
      return false;
    }

    let freeSlot = -1;
    for (let i = 0; i < budget.maxVoices; i++) {
      if (budget.activeUntilMs[i]! <= now) {
        freeSlot = i;
        break;
      }
    }
    if (freeSlot === -1) {
      return false;
    }

    budget.lastTriggerMs = now;
    budget.activeUntilMs[freeSlot] = now + (overrideDurationMs ?? budget.durationMs);
    return true;
  }

  private clearVoiceSlots(id: Exclude<SoundId, 'ski_glide' | 'ski_carve' | 'heli_rotor'>): void {
    const budget = this.budgets[id];
    for (let i = 0; i < budget.maxVoices; i++) {
      budget.activeUntilMs[i] = -Infinity;
    }
    budget.lastTriggerMs = -Infinity;
  }
}
