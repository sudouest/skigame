import { describe, expect, it } from 'vitest';
import {
  computeGoalVillageSideCheerRatio,
  createGoalVillageCheerTimelineSample,
  GOAL_VILLAGE_CHEER_ENTRY_DELAY_SEC,
  resolveGoalVillageEstimatedMaxScore,
  sampleGoalVillageCheerTimeline,
} from '../../content/goalVillage';
import { GOAL_VILLAGE_CHEER_STEREO_PAN } from '../sfxSynth';
import { EventBus } from '../../core/eventBus';
import type { ReadonlySimState, SimEventMap } from '../../sim/contracts';
import { createStubSimState } from '../../test/simTestFixtures';
import { AudioEngine } from '../audioEngine';
import type {
  AudioFetchFn,
  GoldenGlowPreset,
  GoldenGlowSampleManifest,
  PickupSampleManifest,
  PitchedSampleSpec,
  SampleManifest,
  SoundVolumeMap,
  TimeoutSampleManifest,
  TimeoutSoundPreset,
} from '../types';
import { MockAudioContext, type MockAudioContextOptions } from './mockWebAudio';

function createHarness(
  options: {
    initialMuted?: boolean;
    initialGoldenGlowPreset?: GoldenGlowPreset;
    initialTimeoutSoundPreset?: TimeoutSoundPreset;
    ctxOptions?: MockAudioContextOptions;
    sampleManifest?: SampleManifest;
    handbellSamples?: readonly PitchedSampleSpec[];
    pickupSamples?: PickupSampleManifest;
    goldenGlowSamples?: GoldenGlowSampleManifest;
    timeoutWhiteoutSamples?: TimeoutSampleManifest;
    deliveryPaperSamples?: readonly string[];
    soloCheerSamples?: readonly string[];
    fanfareSamples?: readonly string[];
    soundVolumes?: Partial<Readonly<SoundVolumeMap>>;
    fetchFn?: AudioFetchFn;
    randomFn?: () => number;
  } = {},
) {
  let nowMs = 1000;
  let factoryCalls = 0;
  const ctx = new MockAudioContext(options.ctxOptions);
  const eventBus = new EventBus<SimEventMap>();
  const audio = new AudioEngine(eventBus, {
    initialMuted: options.initialMuted,
    initialGoldenGlowPreset: options.initialGoldenGlowPreset,
    initialTimeoutSoundPreset: options.initialTimeoutSoundPreset,
    sampleManifest: options.sampleManifest,
    handbellSamples: options.handbellSamples,
    pickupSamples: options.pickupSamples,
    goldenGlowSamples: options.goldenGlowSamples,
    timeoutWhiteoutSamples: options.timeoutWhiteoutSamples,
    deliveryPaperSamples: options.deliveryPaperSamples,
    soloCheerSamples: options.soloCheerSamples,
    fanfareSamples: options.fanfareSamples,
    soundVolumes: options.soundVolumes,
    fetchFn: options.fetchFn,
    randomFn: options.randomFn,
    nowMs: () => nowMs,
    contextFactory: () => {
      factoryCalls++;
      return ctx;
    },
  });

  const advanceMs = (ms: number): void => {
    nowMs += ms;
    ctx.currentTime += ms / 1000;
  };

  return {
    audio,
    ctx,
    eventBus,
    getFactoryCalls: () => factoryCalls,
    getNowMs: () => nowMs,
    advanceMs,
  };
}

/**
 * Resolves the 3-bus + limiter + masterGain nodes created by AudioEngine.unlock().
 * Allocation order inside unlock():
 *   gains[0]=skiBusGain, gains[1]=heliBusGain, gains[2]=sfxBusGain, gains[3]=masterGain
 *   gains[4]=skiGlideGain, gains[5]=skiCarveGain
 *   gains[6]=heliOutputGain, gains[7]=heliChopGain, gains[8]=heliLfoDepth, gains[9]=heliTurbineGain
 */
function getBusNodes(ctx: MockAudioContext) {
  return {
    skiBusGain: ctx.gains[0]!,
    heliBusGain: ctx.gains[1]!,
    sfxBusGain: ctx.gains[2]!,
    masterGain: ctx.gains[3]!,
    skiGlideGain: ctx.gains[4]!,
    skiCarveGain: ctx.gains[5]!,
    heliOutputGain: ctx.gains[6]!,
    skiGlideFilter: ctx.filters[0]!,
    skiCarveFilter: ctx.filters[1]!,
    heliRotorFilter: ctx.filters[2]!,
    heliLfoOsc: ctx.oscillators[0]!,
    heliTurbineOsc: ctx.oscillators[1]!,
    compressor: ctx.compressors[0]!,
  };
}

describe('AudioEngine', () => {
  it('operates cleanly as a silent no-op in headless Node without Web Audio', () => {
    const eventBus = new EventBus<SimEventMap>();
    const audio = new AudioEngine(eventBus);
    const state = createStubSimState({ elapsedSec: 1.0, timeRemainingSec: 10.0, clockEnabled: true });

    expect(() => audio.unlock()).not.toThrow();
    expect(() => audio.sync(state, 'playing', 1 / 60)).not.toThrow();
    expect(() => audio.setMuted(true)).not.toThrow();
    expect(audio.isMuted()).toBe(true);
    expect(() => audio.setSuspended(true)).not.toThrow();
    expect(() => audio.setSuspended(false)).not.toThrow();
    expect(() => audio.resetRunState(2)).not.toThrow();

    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_classic',
      worldX: 0,
      worldY: 0,
      worldZ: 0,
      lockedPoints: 200,
      timeBonusSec: 3,
      isGlowing: true,
      carriedCount: 1,
      maxCapacity: 12,
    });

    expect(() => audio.dispose()).not.toThrow();
    expect(eventBus.listenerCount()).toBe(0);
  });

  it('lazily creates the 3-bus -> limiter -> masterGain graph on unlock() with iOS silent buffer', () => {
    const { audio, ctx, getFactoryCalls } = createHarness();
    expect(getFactoryCalls()).toBe(0);

    audio.unlock();
    expect(getFactoryCalls()).toBe(1);
    expect(ctx.resumeCalls).toBe(1);
    expect(ctx.state).toBe('running');

    const { skiBusGain, heliBusGain, sfxBusGain, masterGain, compressor } = getBusNodes(ctx);

    // Verify compressor limiter settings
    expect(compressor.threshold.value).toBe(-8);
    expect(compressor.knee.value).toBe(12);
    expect(compressor.ratio.value).toBe(6);
    expect(compressor.attack.value).toBeCloseTo(0.003, 5);
    expect(compressor.release.value).toBeCloseTo(0.15, 5);

    // Verify 3-bus routing -> compressor -> masterGain -> destination
    expect(skiBusGain.connections).toContain(compressor);
    expect(heliBusGain.connections).toContain(compressor);
    expect(sfxBusGain.connections).toContain(compressor);
    expect(compressor.connections).toContain(masterGain);
    expect(masterGain.connections).toContain(ctx.destination);

    // Verify 1-sample silent iOS unlock buffer + persistent ski & heli looping sources
    expect(ctx.buffers[0]!.length).toBe(1);
    expect(ctx.bufferSources[0]!.startedAt).toBe(0);
    expect(ctx.bufferSources[1]!.loop).toBe(true); // SkiSurfaceSynth
    expect(ctx.bufferSources[2]!.loop).toBe(true); // HeliRotorSynth

    // Subsequent unlock() does not recreate context
    audio.unlock();
    expect(getFactoryCalls()).toBe(1);

    audio.dispose();
  });

  it('modulates ski_glide and ski_carve across speed, carve, brake, surfaces, recovering, and gates cleanly with dirty checks', () => {
    const { audio, ctx } = createHarness();
    audio.unlock();
    const { skiBusGain, skiGlideGain, skiCarveGain, skiGlideFilter, skiCarveFilter } = getBusNodes(ctx);

    // Silent on cover/menu/paused
    audio.sync(createStubSimState({ currSkier: { speed: 18, grounded: true } }), 'cover', 1 / 60);
    expect(skiGlideGain.gain.value).toBe(0);
    expect(skiCarveGain.gain.value).toBe(0);
    expect(skiBusGain.gain.value).toBe(0);

    // Both glide and carve use bandpass snow-scrape filters (no lowpass wind rumble)
    expect(skiGlideFilter.type).toBe('bandpass');
    expect(skiCarveFilter.type).toBe('bandpass');

    // Active while playing & grounded & speed > 1.0 (packed snow, straight)
    const packedStraight = createStubSimState({
      skierState: 'skiing',
      currSkier: { speed: 15, grounded: true, walking: false, carveAngleRad: 0, brakeAmount: 0 },
      surfaceSample: { surfaceType: 'packed' },
    });
    audio.sync(packedStraight, 'playing', 1 / 60);
    expect(skiBusGain.gain.value).toBe(1);
    expect(skiGlideGain.gain.value).toBeGreaterThan(0.014);
    expect(skiGlideGain.gain.value).toBeLessThan(0.042);
    expect(skiCarveGain.gain.value).toBe(0);
    const packedFreq = skiGlideFilter.frequency.value;

    // Dirty check: repeating identical frame emits zero redundant setTargetAtTime calls
    const glideWritesBefore = skiGlideGain.gain.setTargetCalls.length;
    const freqWritesBefore = skiGlideFilter.frequency.setTargetCalls.length;
    audio.sync(packedStraight, 'playing', 1 / 60);
    expect(skiGlideGain.gain.setTargetCalls.length).toBe(glideWritesBefore);
    expect(skiGlideFilter.frequency.setTargetCalls.length).toBe(freqWritesBefore);

    // Powder lowers glide cutoff; ice raises glide cutoff and Q
    audio.sync(
      createStubSimState({
        currSkier: { speed: 15, grounded: true },
        surfaceSample: { surfaceType: 'powder' },
      }),
      'playing',
      1 / 60,
    );
    const powderFreq = skiGlideFilter.frequency.value;
    expect(powderFreq).toBeLessThan(packedFreq);

    audio.sync(
      createStubSimState({
        currSkier: { speed: 15, grounded: true },
        surfaceSample: { surfaceType: 'ice' },
      }),
      'playing',
      1 / 60,
    );
    const iceFreq = skiGlideFilter.frequency.value;
    expect(iceFreq).toBeGreaterThan(packedFreq);

    // Carve + brake triggers ski_carve when speed > 2.2 and intensity > 0.6
    audio.sync(
      createStubSimState({
        currSkier: { speed: 14, grounded: true, carveAngleRad: 0.45, brakeAmount: 0.5 },
        surfaceSample: { surfaceType: 'ice' },
      }),
      'playing',
      1 / 60,
    );
    expect(skiCarveGain.gain.value).toBeGreaterThan(0.035);
    expect(skiGlideGain.gain.value).toBeLessThan(skiCarveGain.gain.value);
    const iceCarveQ = skiCarveFilter.Q.value;

    audio.sync(
      createStubSimState({
        currSkier: { speed: 14, grounded: true, carveAngleRad: 0.45, brakeAmount: 0.5 },
        surfaceSample: { surfaceType: 'powder' },
      }),
      'playing',
      1 / 60,
    );
    expect(skiCarveFilter.Q.value).toBeLessThan(iceCarveQ);

    // Active during 'recovering' state (no silent gap right after stand-up)
    audio.sync(
      createStubSimState({
        skierState: 'recovering',
        currSkier: { speed: 10, grounded: true, walking: false },
      }),
      'playing',
      1 / 60,
    );
    expect(skiBusGain.gain.value).toBe(1);
    expect(skiGlideGain.gain.value).toBeGreaterThan(0.01);

    // Silenced when airborne, walking, or in wipeout/airlift
    audio.sync(
      createStubSimState({ skierState: 'skiing', currSkier: { speed: 15, grounded: false } }),
      'playing',
      1 / 60,
    );
    expect(skiGlideGain.gain.value).toBe(0);
    expect(skiCarveGain.gain.value).toBe(0);

    audio.sync(
      createStubSimState({ skierState: 'skiing', currSkier: { speed: 4, grounded: true, walking: true } }),
      'playing',
      1 / 60,
    );
    expect(skiGlideGain.gain.value).toBe(0);

    audio.dispose();
  });

  it('modulates heli_rotor by rebase-invariant camera distance and phase envelopes, unaffected by wipeout ski ducking', () => {
    const { audio, ctx, eventBus } = createHarness();
    audio.unlock();
    const { skiBusGain, heliBusGain, heliOutputGain, heliLfoOsc, heliTurbineOsc } = getBusNodes(ctx);

    // Wipeout ducks skiBusGain (tau = 0.02s) WITHOUT cutting heliBusGain
    audio.sync(createStubSimState({ skierState: 'skiing', currSkier: { speed: 14, grounded: true } }), 'playing', 1 / 60);
    expect(skiBusGain.gain.value).toBe(1);
    expect(heliBusGain.gain.value).toBe(1);

    eventBus.emit('PLAYER_WIPEOUT', {
      hazardId: 'chasm',
      effect: 'wipeout',
      presentsDropped: 2,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
      recoverySec: 1.5,
    });
    expect(skiBusGain.gain.value).toBe(0);
    expect(skiBusGain.gain.setTargetCalls.at(-1)?.timeConstant).toBeCloseTo(0.02, 5);
    expect(heliBusGain.gain.value).toBe(1);

    // Approach phase fade-in over phaseProgress 0..0.15
    audio.sync(
      createStubSimState({
        skierState: 'airlift',
        currCamera: { posX: 0, posY: 4, posZ: 6 },
        airlift: { active: true, phase: 'approach', phaseProgress: 0.05, heliX: 0, heliY: 14, heliZ: 6 },
      }),
      'playing',
      1 / 60,
    );
    const earlyApproachGain = heliOutputGain.gain.value;
    expect(earlyApproachGain).toBeGreaterThan(0);

    audio.sync(
      createStubSimState({
        skierState: 'airlift',
        currCamera: { posX: 0, posY: 4, posZ: 6 },
        airlift: { active: true, phase: 'approach', phaseProgress: 0.2, heliX: 0, heliY: 14, heliZ: 6 },
      }),
      'playing',
      1 / 60,
    );
    const fullApproachGain = heliOutputGain.gain.value;
    expect(fullApproachGain).toBeGreaterThan(earlyApproachGain);
    expect(heliOutputGain.gain.setTargetCalls.at(-1)?.timeConstant).toBeCloseTo(0.05, 5);

    // Hoist load/blade-pitch shift raises LFO & turbine frequencies
    const approachLfo = heliLfoOsc.frequency.value;
    const approachTurbine = heliTurbineOsc.frequency.value;
    audio.sync(
      createStubSimState({
        skierState: 'airlift',
        currCamera: { posX: 0, posY: 4, posZ: 6 },
        airlift: { active: true, phase: 'hoist', phaseProgress: 0.5, heliX: 0, heliY: 14, heliZ: 6 },
      }),
      'playing',
      1 / 60,
    );
    const hoistGain = heliOutputGain.gain.value;
    expect(heliLfoOsc.frequency.value).toBeGreaterThan(approachLfo);
    expect(heliTurbineOsc.frequency.value).toBeGreaterThan(approachTurbine);

    // 100% rebase invariance: shifting both heli and camera by (-128, -256, +128) keeps identical gain with zero writes
    const heliWritesBefore = heliOutputGain.gain.setTargetCalls.length;
    audio.sync(
      createStubSimState({
        skierState: 'airlift',
        currCamera: { posX: -128, posY: -252, posZ: 134 },
        airlift: { active: true, phase: 'hoist', phaseProgress: 0.5, heliX: -128, heliY: -242, heliZ: 134 },
      }),
      'playing',
      1 / 60,
    );
    expect(heliOutputGain.gain.value).toBeCloseTo(hoistGain, 6);
    expect(heliOutputGain.gain.setTargetCalls.length).toBe(heliWritesBefore);

    // Distance rolloff between 18m and 75m
    audio.sync(
      createStubSimState({
        skierState: 'airlift',
        currCamera: { posX: 0, posY: 0, posZ: 0 },
        airlift: { active: true, phase: 'transit', phaseProgress: 0.5, heliX: 0, heliY: 45, heliZ: 0 },
      }),
      'playing',
      1 / 60,
    );
    const midDistGain = heliOutputGain.gain.value;
    expect(midDistGain).toBeLessThan(hoistGain);
    expect(midDistGain).toBeGreaterThan(0);

    audio.sync(
      createStubSimState({
        skierState: 'airlift',
        currCamera: { posX: 0, posY: 0, posZ: 0 },
        airlift: { active: true, phase: 'transit', phaseProgress: 0.5, heliX: 0, heliY: 80, heliZ: 0 },
      }),
      'playing',
      1 / 60,
    );
    expect(heliOutputGain.gain.value).toBe(0);

    // Depart phase smoothstep fade-out to 0 by phaseProgress = 1
    audio.sync(
      createStubSimState({
        skierState: 'airlift',
        currCamera: { posX: 0, posY: 0, posZ: 0 },
        airlift: { active: true, phase: 'depart', phaseProgress: 0.25, heliX: 0, heliY: 12, heliZ: 0 },
      }),
      'playing',
      1 / 60,
    );
    expect(heliOutputGain.gain.value).toBeGreaterThan(0);

    audio.sync(
      createStubSimState({
        skierState: 'airlift',
        currCamera: { posX: 0, posY: 0, posZ: 0 },
        airlift: { active: true, phase: 'depart', phaseProgress: 1.0, heliX: 0, heliY: 12, heliZ: 0 },
      }),
      'playing',
      1 / 60,
    );
    expect(heliOutputGain.gain.value).toBe(0);

    // Pausing ramps BOTH skiBusGain and heliBusGain to 0 (tau = 0.03s)
    audio.sync(
      createStubSimState({
        skierState: 'airlift',
        currCamera: { posX: 0, posY: 0, posZ: 0 },
        airlift: { active: true, phase: 'transit', phaseProgress: 0.4, heliX: 0, heliY: 12, heliZ: 0 },
      }),
      'playing',
      1 / 60,
    );
    expect(heliBusGain.gain.value).toBe(1);

    audio.sync(
      createStubSimState({
        paused: true,
        skierState: 'airlift',
        currCamera: { posX: 0, posY: 0, posZ: 0 },
        airlift: { active: true, phase: 'transit', phaseProgress: 0.4, heliX: 0, heliY: 12, heliZ: 0 },
      }),
      'paused',
      1 / 60,
    );
    expect(skiBusGain.gain.value).toBe(0);
    expect(heliBusGain.gain.value).toBe(0);
    expect(heliBusGain.gain.setTargetCalls.at(-1)?.timeConstant).toBeCloseTo(0.03, 5);

    audio.dispose();
  });

  it('triggers push_off and ski_land edge detectors accurately and respects all suppression guards', () => {
    const { audio, ctx, eventBus, advanceMs } = createHarness();
    audio.unlock();

    // Prime baseline: stationary ready for push-off
    audio.sync(
      createStubSimState({
        worldGeneration: 1,
        skierState: 'skiing',
        pushOff: { ready: true, context: 'start', goalPushedOff: false },
        currSkier: { speed: 0, grounded: true },
      }),
      'playing',
      1 / 60,
    );
    const oscBeforePush = ctx.oscillators.length;

    // Valid push-off edge
    audio.sync(
      createStubSimState({
        worldGeneration: 1,
        skierState: 'skiing',
        pushOff: { ready: false, context: 'none', goalPushedOff: false },
        currSkier: { speed: 7.5, grounded: true },
      }),
      'playing',
      1 / 60,
    );
    expect(ctx.oscillators.length).toBeGreaterThan(oscBeforePush);

    // Push-off suppressed across worldGeneration reset
    advanceMs(400);
    audio.sync(
      createStubSimState({
        worldGeneration: 1,
        pushOff: { ready: true, context: 'start', goalPushedOff: false },
        currSkier: { speed: 0, grounded: true },
      }),
      'playing',
      1 / 60,
    );
    const oscBeforeResetPush = ctx.oscillators.length;
    audio.sync(
      createStubSimState({
        worldGeneration: 2,
        pushOff: { ready: false, context: 'none', goalPushedOff: false },
        currSkier: { speed: 8.0, grounded: true },
      }),
      'playing',
      1 / 60,
    );
    expect(ctx.oscillators.length).toBe(oscBeforeResetPush);

    // Short micro-hop (< 0.14s airborne) suppresses ski_land
    advanceMs(300);
    audio.sync(createStubSimState({ worldGeneration: 2, currSkier: { grounded: true, speed: 12 } }), 'playing', 1 / 60);
    const oscBeforeHop = ctx.oscillators.length;
    audio.sync(createStubSimState({ worldGeneration: 2, currSkier: { grounded: false, speed: 12 } }), 'playing', 0.08);
    audio.sync(createStubSimState({ worldGeneration: 2, currSkier: { grounded: true, speed: 12 } }), 'playing', 1 / 60);
    expect(ctx.oscillators.length).toBe(oscBeforeHop);

    // Real jump (>= 0.14s airborne) triggers ski_land with boosted thump gain (+50%)
    advanceMs(300);
    const oscBeforeLand = ctx.oscillators.length;
    const gainsBeforeLand = ctx.gains.length;
    audio.sync(createStubSimState({ worldGeneration: 2, currSkier: { grounded: false, speed: 16 } }), 'playing', 0.1);
    audio.sync(createStubSimState({ worldGeneration: 2, currSkier: { grounded: false, speed: 16 } }), 'playing', 0.08);
    audio.sync(createStubSimState({ worldGeneration: 2, currSkier: { grounded: true, speed: 16 } }), 'playing', 1 / 60);
    expect(ctx.oscillators.length).toBeGreaterThan(oscBeforeLand);
    const landThumpPeak = ctx.gains[gainsBeforeLand]!.gain.rampCalls.find((r) => r.kind === 'linear')?.value ?? 0;
    expect(landThumpPeak).toBeGreaterThanOrEqual(0.25);

    // Suppressed during active whiteout_angels transition
    advanceMs(300);
    const oscBeforeAngels = ctx.oscillators.length;
    const angelBase = createStubSimState({ worldGeneration: 2 });
    const angelActive: ReadonlySimState = {
      ...angelBase,
      campaign: {
        ...angelBase.campaign,
        transition: {
          ...angelBase.campaign.transition,
          active: true,
          theme: 'whiteout_angels',
          phase: 'opening',
        },
      },
      currSkier: { ...angelBase.currSkier, grounded: false, speed: 12 },
    };
    audio.sync(angelActive, 'playing', 0.2);
    audio.sync(
      { ...angelActive, currSkier: { ...angelActive.currSkier, grounded: true, speed: 12 } },
      'playing',
      1 / 60,
    );
    expect(ctx.oscillators.length).toBe(oscBeforeAngels);

    // Suppressed when prevSkierState !== 'skiing' (e.g. airlift dropoff)
    advanceMs(300);
    const oscBeforeDropoff = ctx.oscillators.length;
    audio.sync(
      createStubSimState({ worldGeneration: 2, skierState: 'airlift', currSkier: { grounded: false, speed: 5 } }),
      'playing',
      0.2,
    );
    audio.sync(
      createStubSimState({ worldGeneration: 2, skierState: 'skiing', currSkier: { grounded: true, speed: 5 } }),
      'playing',
      1 / 60,
    );
    expect(ctx.oscillators.length).toBe(oscBeforeDropoff);

    // Suppressed within 120ms of PLAYER_RECOVERED
    advanceMs(300);
    audio.sync(createStubSimState({ worldGeneration: 2, currSkier: { grounded: false, speed: 12 } }), 'playing', 0.2);
    eventBus.emit('PLAYER_RECOVERED', { worldX: 0, worldY: 0, worldZ: 0, invulnerableSec: 1.5 });
    advanceMs(60); // still within 120ms window
    const oscBeforeRecoveredLand = ctx.oscillators.length;
    audio.sync(createStubSimState({ worldGeneration: 2, currSkier: { grounded: true, speed: 12 } }), 'playing', 1 / 60);
    expect(ctx.oscillators.length).toBe(oscBeforeRecoveredLand);

    // Suppressed within 120ms of PLAYER_WIPEOUT (stumble)
    advanceMs(300);
    audio.sync(createStubSimState({ worldGeneration: 2, currSkier: { grounded: false, speed: 12 } }), 'playing', 0.2);
    eventBus.emit('PLAYER_WIPEOUT', {
      hazardId: 'stump',
      effect: 'stumble',
      presentsDropped: 1,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
      recoverySec: 0.4,
    });
    advanceMs(60); // still within 120ms window
    const oscBeforeStumbleLand = ctx.oscillators.length;
    audio.sync(createStubSimState({ worldGeneration: 2, currSkier: { grounded: true, speed: 12 } }), 'playing', 1 / 60);
    expect(ctx.oscillators.length).toBe(oscBeforeStumbleLand);

    audio.dispose();
  });

  it('escalates clock_tick using sim elapsedSec, primes immediate 15s crossing, and suppresses frozen/paused/goal states', () => {
    const { audio, ctx, advanceMs } = createHarness();
    audio.unlock();

    const makeClockState = (
      elapsedSec: number,
      timeRemainingSec: number,
      extra: Partial<ReadonlySimState> = {},
    ) =>
      createStubSimState({
        worldGeneration: 1,
        elapsedSec,
        clockEnabled: true,
        clockDrainRate: 1.0,
        timeRemainingSec,
        maxTimeSec: 90,
        gameOver: false,
        ...extra,
      });

    // Prime above 15s -> zero ticks
    audio.sync(makeClockState(10.0, 15.2), 'playing', 1 / 60);
    const oscStart = ctx.oscillators.length;

    // Cross downward from >15.0s to <=15.0s -> fires immediately!
    advanceMs(16);
    audio.sync(makeClockState(10.02, 14.98), 'playing', 1 / 60);
    expect(ctx.oscillators.length).toBe(oscStart + 1);
    const firstTickFreq = ctx.oscillators.at(-1)!.frequency.setValueCalls[0]!.value;

    // 120/144 Hz zero-step render frames (elapsedSec unchanged) -> zero drift, zero extra ticks
    for (let i = 0; i < 120; i++) {
      advanceMs(8);
      audio.sync(makeClockState(10.02, 14.98), 'playing', 1 / 120);
    }
    expect(ctx.oscillators.length).toBe(oscStart + 1);

    // Advance 1.0s of sim elapsedSec -> fires alternating tock!
    let t = 10.02;
    for (let i = 0; i < 10; i++) {
      t += 0.1;
      advanceMs(100);
      audio.sync(makeClockState(t, 14.98 - (t - 10.02)), 'playing', 0.1);
    }
    expect(ctx.oscillators.length).toBe(oscStart + 2);
    const tockFreq = ctx.oscillators.at(-1)!.frequency.setValueCalls[0]!.value;
    expect(tockFreq).toBeLessThan(firstTickFreq); // alternating tick/tock pitch

    // Suppressed when clockDrainRate === 0 (e.g. push-off wait, !autoTimerEnabled)
    const oscBeforeFrozen = ctx.oscillators.length;
    for (let i = 0; i < 15; i++) {
      t += 0.1;
      advanceMs(100);
      audio.sync(makeClockState(t, 4.0, { clockDrainRate: 0 }), 'playing', 0.1);
    }
    expect(ctx.oscillators.length).toBe(oscBeforeFrozen);

    // Suppressed in Goal Stage
    const goalBase = makeClockState(t, 4.0);
    for (let i = 0; i < 10; i++) {
      t += 0.1;
      advanceMs(100);
      audio.sync(
        { ...goalBase, elapsedSec: t, campaign: { ...goalBase.campaign, active: true, inGoalStage: true } },
        'playing',
        0.1,
      );
    }
    expect(ctx.oscillators.length).toBe(oscBeforeFrozen);

    // Critical zone (<= 1.5s): accelerates to 0.25s interval (~4 ticks per second) & higher pitch
    const oscBeforeCrit = ctx.oscillators.length;
    for (let i = 0; i < 10; i++) {
      t += 0.1;
      advanceMs(100);
      audio.sync(makeClockState(t, 1.2), 'playing', 0.1);
    }
    const critTicks = ctx.oscillators.length - oscBeforeCrit;
    expect(critTicks).toBeGreaterThanOrEqual(3);
    const critFreq = ctx.oscillators.at(-1)!.frequency.setValueCalls[0]!.value;
    expect(critFreq).toBeGreaterThan(firstTickFreq);

    // Pause resets accumulator & parity so unpausing does not immediately double-tick
    const oscBeforePause = ctx.oscillators.length;
    audio.sync(makeClockState(t, 10.0, { paused: true }), 'paused', 1 / 60);
    t += 0.05;
    advanceMs(50);
    audio.sync(makeClockState(t, 10.0, { paused: false }), 'playing', 0.05);
    expect(ctx.oscillators.length).toBe(oscBeforePause);

    // Raising timeRemainingSec back above 15s resets crossing gate so next crossing fires immediately
    t += 0.05;
    audio.sync(makeClockState(t, 18.0), 'playing', 0.05);
    t += 0.05;
    advanceMs(50);
    audio.sync(makeClockState(t, 14.9), 'playing', 0.05);
    expect(ctx.oscillators.length).toBe(oscBeforePause + 1);

    // Large elapsedSec hitch emits at most 1 tick per sync() (clamped deltaSimSec <= 0.1)
    const oscBeforeHitch = ctx.oscillators.length;
    t += 5.0;
    advanceMs(5000);
    audio.sync(makeClockState(t, 1.0), 'playing', 0.25);
    expect(ctx.oscillators.length - oscBeforeHitch).toBeLessThanOrEqual(1);

    // 5.0s cadence transition: crossing from >5.0s (1.0s interval) to <=5.0s (0.5s interval)
    // resets residual overshoot so there is NO ~90ms double-tick stutter
    audio.resetRunState(2);
    t = 20.0;
    audio.sync(makeClockState(t, 6.0, { worldGeneration: 2 }), 'playing', 1 / 60);
    // Accumulate 0.90s while interval = 1.0s (no tick yet)
    const oscBefore5s = ctx.oscillators.length;
    for (let i = 0; i < 9; i++) {
      t += 0.1;
      advanceMs(100);
      audio.sync(makeClockState(t, 5.9 - i * 0.1, { worldGeneration: 2 }), 'playing', 0.1);
    }
    expect(ctx.oscillators.length).toBe(oscBefore5s);

    // Cross into <= 5.0s (interval tightens 1.0s -> 0.5s): fires 1 tick and clears overshoot
    t += 0.1;
    advanceMs(100);
    audio.sync(makeClockState(t, 4.95, { worldGeneration: 2 }), 'playing', 0.1);
    expect(ctx.oscillators.length).toBe(oscBefore5s + 1);

    // Next 0.30s MUST NOT fire a premature double-tick
    for (let i = 0; i < 3; i++) {
      t += 0.1;
      advanceMs(100);
      audio.sync(makeClockState(t, 4.85 - i * 0.1, { worldGeneration: 2 }), 'playing', 0.1);
    }
    expect(ctx.oscillators.length).toBe(oscBefore5s + 1);

    // Advancing past ~0.50s fires the next scheduled tick cleanly
    for (let i = 0; i < 2; i++) {
      t += 0.1;
      advanceMs(100);
      audio.sync(makeClockState(t, 4.55 - i * 0.1, { worldGeneration: 2 }), 'playing', 0.1);
    }
    expect(ctx.oscillators.length).toBe(oscBefore5s + 2);

    audio.dispose();
  });

  it('plays all EventBus one-shot cues with tier scaling, panning, fallback without StereoPanner, and long-cue reset stop', () => {
    const { audio, ctx, eventBus, advanceMs } = createHarness();
    audio.unlock();

    // present_pickup (default 'sack_plop'): triangle bounce + sine cushion + ribbon zip (zero sawtooth), climbs with tierRank + carriedCount
    const osc0 = ctx.oscillators.length;
    const src0 = ctx.bufferSources.length;
    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_common',
      worldX: 0,
      worldY: 0,
      worldZ: 0,
      lockedPoints: 50,
      timeBonusSec: 1,
      isGlowing: false,
      carriedCount: 1,
      maxCapacity: 12,
    });
    const commonOscs = ctx.oscillators.slice(osc0);
    const commonOscCount = commonOscs.length;
    const commonBaseHz = commonOscs[0]!.frequency.setValueCalls[0]!.value;
    expect(commonOscCount).toBe(2);
    expect(commonOscs[0]!.type).toBe('triangle');
    expect(commonOscs.every((o) => o.type !== 'sawtooth')).toBe(true);
    expect(ctx.bufferSources.length).toBe(src0 + 1); // 1 ribbon zip noise burst

    advanceMs(100);
    const osc1 = ctx.oscillators.length;
    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_deluxe',
      worldX: 0,
      worldY: 0,
      worldZ: 0,
      lockedPoints: 1000,
      timeBonusSec: 5,
      isGlowing: true,
      carriedCount: 8,
      maxCapacity: 12,
    });
    const deluxeGlowingOscCount = ctx.oscillators.length - osc1;
    const deluxeBaseHz = ctx.oscillators[osc1]!.frequency.setValueCalls[0]!.value;
    expect(deluxeBaseHz).toBeGreaterThan(commonBaseHz);
    expect(deluxeGlowingOscCount).toBeGreaterThan(commonOscCount);

    // children_cheer (procedural fallback when no samples configured)
    const oscBeforeCheer = ctx.oscillators.length;
    eventBus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'village_north',
      countDelivered: 4,
      pointsAwarded: 1200,
      totalScore: 2400,
      timeBonusSec: 8,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
    });
    expect(ctx.oscillators.length).toBeGreaterThan(oscBeforeCheer);

    // golden_glow
    const oscBeforeGlow = ctx.oscillators.length;
    eventBus.emit('GOLDEN_GLOW_ACTIVATED', {
      source: 'slalom_gate',
      durationSec: 6,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
    });
    expect(ctx.oscillators.length).toBeGreaterThan(oscBeforeGlow);

    // impact_stumble vs impact_wipeout
    const oscBeforeStumble = ctx.oscillators.length;
    eventBus.emit('PLAYER_WIPEOUT', {
      hazardId: 'stump',
      effect: 'stumble',
      presentsDropped: 1,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
      recoverySec: 0.4,
    });
    expect(ctx.oscillators.length).toBe(oscBeforeStumble + 1);

    advanceMs(300);
    const oscBeforeWipeout = ctx.oscillators.length;
    eventBus.emit('PLAYER_WIPEOUT', {
      hazardId: 'boulder',
      effect: 'wipeout',
      presentsDropped: 3,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
      recoverySec: 1.2,
    });
    expect(ctx.oscillators.length).toBe(oscBeforeWipeout + 2);

    // CREATURE_TELEGRAPH is ignored (bear_roar SFX removed)
    const oscBeforeBear = ctx.oscillators.length;
    const srcBeforeBear = ctx.bufferSources.length;
    eventBus.emit('CREATURE_TELEGRAPH', {
      creatureDefId: 'bear',
      soundId: 'bear_roar',
      worldX: -5,
      worldY: 0,
      worldZ: -10,
      distanceToPlayerM: 10,
      showEdgeIndicator: true,
      edgeSide: 'left',
    });
    expect(ctx.oscillators.length).toBe(oscBeforeBear);
    expect(ctx.bufferSources.length).toBe(srcBeforeBear);
    expect(ctx.panners.length).toBe(0);

    // chapter_fanfare (pure acoustic handbell choir: zero sawtooth, regular vs finale) and clean cutoff on resetRunState()
    const oscBeforeStdFanfare = ctx.oscillators.length;
    eventBus.emit('GOAL_REACHED', {
      levelNumber: 3,
      levelName: 'Pine Ridge',
      isCampaignFinale: false,
      levelScore: 1000,
      totalScore: 3000,
      levelDelivered: 6,
      timeRemainingSec: 22,
    });
    const stdFanfareOscsList = ctx.oscillators.slice(oscBeforeStdFanfare);
    const stdFanfareOscs = stdFanfareOscsList.length;
    expect(stdFanfareOscsList.every((o) => o.type !== 'sawtooth')).toBe(true);

    advanceMs(5400);
    const oscBeforeFinale = ctx.oscillators.length;
    const gainsBeforeFinale = ctx.gains.length;
    eventBus.emit('GOAL_REACHED', {
      levelNumber: 12,
      levelName: 'Grand Summit',
      isCampaignFinale: true,
      levelScore: 5000,
      totalScore: 25000,
      levelDelivered: 12,
      timeRemainingSec: 30,
    });
    const finaleOscsList = ctx.oscillators.slice(oscBeforeFinale);
    const finaleOscs = finaleOscsList.length;
    expect(finaleOscs).toBeGreaterThan(stdFanfareOscs);
    expect(finaleOscsList.every((o) => o.type !== 'sawtooth')).toBe(true);

    const finaleCueGain = ctx.gains[gainsBeforeFinale]!;
    const finaleFirstOsc = ctx.oscillators[oscBeforeFinale]!;
    const stopsBeforeReset = finaleFirstOsc.stopCalls;
    audio.resetRunState(5);
    expect(finaleFirstOsc.stopCalls).toBeGreaterThan(stopsBeforeReset);
    expect(finaleFirstOsc.stoppedAt).toBeCloseTo(ctx.currentTime + 0.05, 5);
    expect(finaleCueGain.disconnected).toBe(false);
    expect(finaleCueGain.gain.cancelledCount).toBeGreaterThanOrEqual(1);
    expect(finaleCueGain.gain.value).toBe(0);

    // timeout_whiteout and clean click-free fade-out cutoff on resetRunState()
    advanceMs(1500);
    const oscBeforeTimeout = ctx.oscillators.length;
    const gainsBeforeTimeout = ctx.gains.length;
    eventBus.emit('LEVEL_TIMED_OUT', {
      levelNumber: 2,
      attemptNumber: 1,
      revertedScore: 500,
    });
    expect(ctx.oscillators.length).toBeGreaterThan(oscBeforeTimeout);
    const timeoutCueGain = ctx.gains[gainsBeforeTimeout]!;
    const timeoutFirstOsc = ctx.oscillators[oscBeforeTimeout]!;
    const timeoutStopsBefore = timeoutFirstOsc.stopCalls;
    audio.resetRunState(6);
    expect(timeoutFirstOsc.stopCalls).toBeGreaterThan(timeoutStopsBefore);
    expect(timeoutCueGain.disconnected).toBe(false);
    expect(timeoutCueGain.gain.value).toBe(0);

    audio.dispose();
  });

  it('enforces cooldowns and overlapping voice caps accurately', () => {
    const { audio, ctx, eventBus, advanceMs } = createHarness();
    audio.unlock();

    // present_pickup cooldown (45ms) + voice cap (max 3 overlapping within 280ms)
    const emitPickup = (): void => {
      eventBus.emit('PRESENT_PICKED_UP', {
        presentDefId: 'gift_common',
        worldX: 0,
        worldY: 0,
        worldZ: 0,
        lockedPoints: 50,
        timeBonusSec: 1,
        isGlowing: false,
        carriedCount: 1,
        maxCapacity: 12,
      });
    };

    const startOsc = ctx.oscillators.length;
    emitPickup(); // voice 1 (t=0)
    const after1 = ctx.oscillators.length;
    expect(after1).toBeGreaterThan(startOsc);

    advanceMs(50);
    emitPickup(); // voice 2 (t=50)
    const after2 = ctx.oscillators.length;
    expect(after2).toBeGreaterThan(after1);

    advanceMs(50);
    emitPickup(); // voice 3 (t=100)
    const after3 = ctx.oscillators.length;
    expect(after3).toBeGreaterThan(after2);

    advanceMs(50);
    emitPickup(); // voice 4 (t=150) -> blocked by maxVoices = 3!
    expect(ctx.oscillators.length).toBe(after3);

    advanceMs(150); // t=300 > 280 -> voice 1 expired -> allowed again!
    emitPickup();
    expect(ctx.oscillators.length).toBeGreaterThan(after3);

    audio.dispose();
  });

  it('uses SampleBank sample-first playback when decoded and falls back seamlessly to procedural on failure', async () => {
    // 1. Sample-first success path
    const fetchOk: AudioFetchFn = async () => ({
      ok: true,
      async arrayBuffer() {
        return new ArrayBuffer(256);
      },
    });
    const okHarness = createHarness({
      sampleManifest: {
        children_cheer: ['/skigame/assets/children_cheer_1.mp3'],
      },
      fetchFn: fetchOk,
    });
    okHarness.audio.unlock();
    await okHarness.audio.whenSamplesReady();
    expect(okHarness.ctx.decodeCalls).toBe(1);

    const oscBeforeSampleCheer = okHarness.ctx.oscillators.length;
    const srcBeforeSampleCheer = okHarness.ctx.bufferSources.length;
    okHarness.eventBus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'alpine_square',
      countDelivered: 2,
      pointsAwarded: 500,
      totalScore: 500,
      timeBonusSec: 4,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
    });
    // Uses BufferSource sample (zero procedural oscillators added)
    expect(okHarness.ctx.bufferSources.length).toBe(srcBeforeSampleCheer + 1);
    expect(okHarness.ctx.oscillators.length).toBe(oscBeforeSampleCheer);
    okHarness.audio.dispose();

    // 2. Decode failure -> seamless procedural fallback
    const failHarness = createHarness({
      ctxOptions: { failDecode: true },
      sampleManifest: {
        children_cheer: ['/skigame/assets/children_cheer_1.mp3'],
      },
      fetchFn: fetchOk,
    });
    failHarness.audio.unlock();
    await failHarness.audio.whenSamplesReady();

    const oscBeforeFallback = failHarness.ctx.oscillators.length;
    failHarness.eventBus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'alpine_square',
      countDelivered: 2,
      pointsAwarded: 500,
      totalScore: 500,
      timeBonusSec: 4,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
    });
    expect(failHarness.ctx.oscillators.length).toBeGreaterThan(oscBeforeFallback);
    failHarness.audio.dispose();

    // 3. HTTP 404 (ok: false) -> seamless procedural fallback with zero decode calls
    const notFoundHarness = createHarness({
      sampleManifest: {
        children_cheer: ['/skigame/assets/missing.mp3'],
      },
      fetchFn: async () => ({
        ok: false,
        async arrayBuffer() {
          return new ArrayBuffer(0);
        },
      }),
    });
    notFoundHarness.audio.unlock();
    await notFoundHarness.audio.whenSamplesReady();
    expect(notFoundHarness.ctx.decodeCalls).toBe(0);
    const oscBefore404 = notFoundHarness.ctx.oscillators.length;
    notFoundHarness.eventBus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'alpine_square',
      countDelivered: 2,
      pointsAwarded: 500,
      totalScore: 500,
      timeBonusSec: 4,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
    });
    expect(notFoundHarness.ctx.oscillators.length).toBeGreaterThan(oscBefore404);
    notFoundHarness.audio.dispose();

    // 4. Rejected fetch() network error -> seamless procedural fallback
    const networkErrHarness = createHarness({
      sampleManifest: {
        children_cheer: ['/skigame/assets/children_cheer_1.mp3'],
      },
      fetchFn: async () => {
        throw new Error('Network unreachable');
      },
    });
    networkErrHarness.audio.unlock();
    await networkErrHarness.audio.whenSamplesReady();
    const oscBeforeNetErr = networkErrHarness.ctx.oscillators.length;
    networkErrHarness.eventBus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'alpine_square',
      countDelivered: 2,
      pointsAwarded: 500,
      totalScore: 500,
      timeBonusSec: 4,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
    });
    expect(networkErrHarness.ctx.oscillators.length).toBeGreaterThan(oscBeforeNetErr);
    networkErrHarness.audio.dispose();
  });

  it('supports switching and previewing all 3 present_pickup presets with sample-first pickupSamples, legacy manifest fallback, and procedural fallbacks', async () => {
    const fetchOk: AudioFetchFn = async () => ({
      ok: true,
      async arrayBuffer() {
        return new ArrayBuffer(320);
      },
    });
    const h = createHarness({
      pickupSamples: {
        paper_pop: [
          '/skigame/assets/pickup_paper_1.mp3',
          '/skigame/assets/pickup_paper_2.mp3',
        ],
        sleigh_shake: [
          '/skigame/assets/sleigh_pickup_1.mp3',
          '/skigame/assets/sleigh_pickup_2.mp3',
        ],
        sack_plop: [
          '/skigame/assets/pickup_sack_1.mp3',
          '/skigame/assets/pickup_sack_2.mp3',
        ],
      },
      fetchFn: fetchOk,
    });
    h.audio.unlock();
    await h.audio.whenSamplesReady();
    expect(h.ctx.decodeCalls).toBe(6);
    expect(h.audio.getPickupSoundPreset()).toBe('sack_plop');

    // Sample-first playback across all 3 presets: 1 BufferSource (normal), 2 BufferSources (glowing, higher rate on 2nd), 0 oscillators
    const presets = ['paper_pop', 'sleigh_shake', 'sack_plop'] as const;
    for (const preset of presets) {
      h.audio.setPickupSoundPreset(preset);
      expect(h.audio.getPickupSoundPreset()).toBe(preset);
      h.advanceMs(350);
      const oscBefore = h.ctx.oscillators.length;
      const gainsBefore = h.ctx.gains.length;
      const srcBefore = h.ctx.bufferSources.length;
      h.audio.previewPresentPickup(false);
      expect(h.ctx.oscillators.length).toBe(oscBefore);
      expect(h.ctx.bufferSources.length).toBe(srcBefore + 1);
      if (preset === 'sack_plop') {
        expect(h.ctx.gains[gainsBefore]!.gain.value).toBeCloseTo(0.096, 4);
      }

      h.advanceMs(350);
      const srcBeforeGlow = h.ctx.bufferSources.length;
      h.audio.previewPresentPickup(true);
      expect(h.ctx.oscillators.length).toBe(oscBefore);
      expect(h.ctx.bufferSources.length).toBe(srcBeforeGlow + 2);
      const firstRate = h.ctx.bufferSources[srcBeforeGlow]!.playbackRate.value;
      const secondRate = h.ctx.bufferSources[srcBeforeGlow + 1]!.playbackRate.value;
      expect(secondRate).toBeGreaterThan(firstRate);
    }
    h.audio.dispose();

    // Legacy sampleManifest.present_pickup fallback still serves sleigh_shake
    const legacy = createHarness({
      sampleManifest: {
        present_pickup: [
          '/skigame/assets/sleigh_pickup_1.mp3',
          '/skigame/assets/sleigh_pickup_2.mp3',
        ],
      },
      fetchFn: fetchOk,
    });
    legacy.audio.unlock();
    await legacy.audio.whenSamplesReady();
    legacy.audio.setPickupSoundPreset('sleigh_shake');
    const legacyOsc = legacy.ctx.oscillators.length;
    const legacySrc = legacy.ctx.bufferSources.length;
    legacy.audio.previewPresentPickup(false);
    expect(legacy.ctx.oscillators.length).toBe(legacyOsc);
    expect(legacy.ctx.bufferSources.length).toBe(legacySrc + 1);
    legacy.audio.dispose();

    // Procedural fallbacks for all 3 presets when no pickup samples are configured
    const fb = createHarness();
    fb.audio.unlock();

    // 1. paper_pop fallback (normal + glowing)
    fb.audio.setPickupSoundPreset('paper_pop');
    const oscBeforePaper = fb.ctx.oscillators.length;
    const srcBeforePaper = fb.ctx.bufferSources.length;
    fb.audio.previewPresentPickup(false);
    expect(fb.ctx.oscillators.length).toBe(oscBeforePaper + 1);
    expect(fb.ctx.bufferSources.length).toBe(srcBeforePaper + 3);
    fb.advanceMs(350);
    const oscBeforePaperGlow = fb.ctx.oscillators.length;
    fb.audio.previewPresentPickup(true);
    expect(fb.ctx.oscillators.length).toBe(oscBeforePaperGlow + 2);

    // 2. sleigh_shake fallback (glowing)
    fb.audio.setPickupSoundPreset('sleigh_shake');
    fb.advanceMs(350);
    const srcFb = fb.ctx.bufferSources.length;
    const oscFb = fb.ctx.oscillators.length;
    fb.audio.previewPresentPickup(true);
    expect(fb.ctx.bufferSources.length).toBe(srcFb + 4);
    expect(fb.ctx.oscillators.length).toBe(oscFb + 2);

    // 3. sack_plop fallback (normal + glowing)
    fb.audio.setPickupSoundPreset('sack_plop');
    fb.advanceMs(350);
    const oscBeforeSack = fb.ctx.oscillators.length;
    const srcBeforeSack = fb.ctx.bufferSources.length;
    fb.audio.previewPresentPickup(false);
    expect(fb.ctx.oscillators.length).toBe(oscBeforeSack + 2);
    expect(fb.ctx.bufferSources.length).toBe(srcBeforeSack + 1);
    expect(fb.ctx.oscillators[oscBeforeSack]!.type).toBe('triangle');
    fb.advanceMs(350);
    const oscBeforeSackGlow = fb.ctx.oscillators.length;
    const srcBeforeSackGlow = fb.ctx.bufferSources.length;
    fb.audio.previewPresentPickup(true);
    expect(fb.ctx.oscillators.length).toBe(oscBeforeSackGlow + 3);
    expect(fb.ctx.bufferSources.length).toBe(srcBeforeSackGlow + 2);
    fb.audio.dispose();
  });

  it('routes child_solo to 3 distinct solo voices, routes multi-child zones to 3 distinct group cheers, layers proportional wrapping paper, stops on reset, and supports previewPresentDelivery()', async () => {
    const mockLengths: Record<string, number> = {
      '/skigame/assets/children_cheer_1.mp3': 70101,
      '/skigame/assets/children_cheer_2.mp3': 70202,
      '/skigame/assets/children_cheer_3.mp3': 70303,
      '/skigame/assets/child_cheer_solo_1.mp3': 35101,
      '/skigame/assets/child_cheer_solo_2.mp3': 35202,
      '/skigame/assets/child_cheer_solo_3.mp3': 35303,
      '/skigame/assets/deliver_paper_1.mp3': 132300,
      '/skigame/assets/deliver_paper_2.mp3': 132300,
    };
    const fetchByUrl: AudioFetchFn = async (url: string) => ({
      ok: true,
      async arrayBuffer() {
        return new ArrayBuffer(mockLengths[url] ?? 132300);
      },
    });
    const h = createHarness({
      sampleManifest: {
        children_cheer: [
          '/skigame/assets/children_cheer_1.mp3',
          '/skigame/assets/children_cheer_2.mp3',
          '/skigame/assets/children_cheer_3.mp3',
        ],
      },
      soloCheerSamples: [
        '/skigame/assets/child_cheer_solo_1.mp3',
        '/skigame/assets/child_cheer_solo_2.mp3',
        '/skigame/assets/child_cheer_solo_3.mp3',
      ],
      deliveryPaperSamples: [
        '/skigame/assets/deliver_paper_1.mp3',
        '/skigame/assets/deliver_paper_2.mp3',
      ],
      fetchFn: fetchByUrl,
    });
    h.audio.unlock();
    await h.audio.whenSamplesReady();
    expect(h.ctx.decodeCalls).toBe(8);

    // 1. 3 consecutive deliveries to 'child_solo' cycle through ALL 3 distinct solo voices (never group)
    const soloLengths: number[] = [];
    for (let i = 0; i < 3; i++) {
      h.advanceMs(3000);
      const gainsBefore = h.ctx.gains.length;
      const srcBefore = h.ctx.bufferSources.length;
      h.eventBus.emit('PRESENT_DELIVERED', {
        deliveryZoneId: 'child_solo',
        countDelivered: 1,
        pointsAwarded: 100,
        totalScore: 100,
        timeBonusSec: 1,
        worldX: 0,
        worldY: 0,
        worldZ: 0,
      });
      expect(h.ctx.bufferSources.length).toBe(srcBefore + 2);
      const soloCheerGain = h.ctx.gains[gainsBefore + 2]!.gain.rampCalls.find((r) => r.kind === 'linear')?.value ?? 0;
      expect(soloCheerGain).toBeCloseTo(0.048, 4);
      soloLengths.push(h.ctx.bufferSources[srcBefore + 1]!.buffer!.length);
    }
    expect(new Set(soloLengths).size).toBe(3);
    expect(soloLengths.every((l) => l >= 35100 && l <= 35400)).toBe(true);

    // 2. Multi-child zones cycle through ALL 3 distinct group cheers + proportional wrapping paper
    const expectedCases = [
      { zone: 'sled_duo', count: 1, expectedDur: 0.55 },
      { zone: 'village_plaza', count: 4, expectedDur: 1.15 },
      { zone: 'sled_duo', count: 10, expectedDur: 2.35 },
      { zone: 'village_plaza', count: 12, expectedDur: 2.75 },
    ];
    const groupLengths: number[] = [];
    const paperGains: number[] = [];
    const cheerGains: number[] = [];

    for (let i = 0; i < expectedCases.length; i++) {
      const c = expectedCases[i]!;
      h.advanceMs(3000);
      const srcBefore = h.ctx.bufferSources.length;
      const gainsBefore = h.ctx.gains.length;
      const oscBefore = h.ctx.oscillators.length;
      const tBefore = h.ctx.currentTime;
      h.eventBus.emit('PRESENT_DELIVERED', {
        deliveryZoneId: c.zone,
        countDelivered: c.count,
        pointsAwarded: c.count * 100,
        totalScore: c.count * 100,
        timeBonusSec: c.count,
        worldX: 0,
        worldY: 0,
        worldZ: 0,
      });
      expect(h.ctx.oscillators.length).toBe(oscBefore);
      expect(h.ctx.bufferSources.length).toBe(srcBefore + 2);
      const paperSrc = h.ctx.bufferSources[srcBefore]!;
      const cheerSrc = h.ctx.bufferSources[srcBefore + 1]!;
      const paperGain = h.ctx.gains[gainsBefore + 1]!;
      const cheerGain = h.ctx.gains[gainsBefore + 2]!;
      groupLengths.push(cheerSrc.buffer!.length);
      expect(paperSrc.startedAt).toBeCloseTo(tBefore, 3);
      expect(cheerSrc.startedAt).toBeCloseTo(tBefore + 0.08, 3);
      const durPlayed = (paperSrc.stoppedAt ?? 0) - (paperSrc.startedAt ?? 0) - 0.02;
      expect(durPlayed).toBeCloseTo(c.expectedDur, 2);
      paperGains.push(paperGain.gain.rampCalls.find((r) => r.kind === 'linear')?.value ?? 0);
      cheerGains.push(cheerGain.gain.rampCalls.find((r) => r.kind === 'linear')?.value ?? 0);
    }

    expect(new Set(groupLengths.slice(0, 3)).size).toBe(3);
    expect(groupLengths.every((l) => l >= 70100 && l <= 70400)).toBe(true);
    expect(paperGains[0]!).toBeCloseTo(0.123, 4);
    expect(paperGains[3]!).toBeCloseTo(0.141, 4);
    expect(paperGains[1]!).toBeGreaterThan(paperGains[0]!);
    expect(paperGains[2]!).toBeGreaterThan(paperGains[1]!);
    expect(paperGains[3]!).toBeGreaterThanOrEqual(paperGains[2]!);
    expect(cheerGains[0]!).toBeCloseTo(0.051, 4);
    expect(cheerGains[2]!).toBeCloseTo(0.066, 4);
    expect(cheerGains[1]!).toBeGreaterThan(cheerGains[0]!);
    expect(cheerGains[2]!).toBeGreaterThan(cheerGains[1]!);

    // resetRunState() fades the shared cueGain to 0 and stops BOTH paper & cheer sources cleanly
    const lastPaperSrc = h.ctx.bufferSources.at(-2)!;
    const lastCheerSrc = h.ctx.bufferSources.at(-1)!;
    const sharedCueGain = h.ctx.gains.at(-3)!;
    const paperStopsBefore = lastPaperSrc.stopCalls;
    const cheerStopsBefore = lastCheerSrc.stopCalls;
    h.audio.resetRunState(2);
    expect(lastPaperSrc.stopCalls).toBe(paperStopsBefore + 1);
    expect(lastCheerSrc.stopCalls).toBe(cheerStopsBefore + 1);
    expect(sharedCueGain.gain.cancelledCount).toBeGreaterThanOrEqual(1);
    expect(sharedCueGain.gain.value).toBe(0);

    // previewPresentDelivery(1, 1) plays a solo buffer; previewPresentDelivery(4, 3) plays a group buffer
    h.advanceMs(50);
    const srcBeforeSoloPreview = h.ctx.bufferSources.length;
    h.audio.previewPresentDelivery(1, 1);
    expect(h.ctx.bufferSources.length).toBe(srcBeforeSoloPreview + 2);
    const soloPreviewLen = h.ctx.bufferSources[srcBeforeSoloPreview + 1]!.buffer!.length;
    expect(soloPreviewLen).toBeGreaterThanOrEqual(35100);
    expect(soloPreviewLen).toBeLessThanOrEqual(35400);

    // Rapid consecutive Solo preview clicks (300 ms apart) stop the previous solo voice so two never overlap
    const prevSoloPaperSrc = h.ctx.bufferSources[srcBeforeSoloPreview]!;
    const prevSoloCheerSrc = h.ctx.bufferSources[srcBeforeSoloPreview + 1]!;
    const prevSoloCueGain = h.ctx.gains.at(-3)!;
    const prevPaperStops = prevSoloPaperSrc.stopCalls;
    const prevCheerStops = prevSoloCheerSrc.stopCalls;
    h.advanceMs(300);
    h.audio.previewPresentDelivery(1, 1);
    expect(prevSoloPaperSrc.stopCalls).toBe(prevPaperStops + 1);
    expect(prevSoloCheerSrc.stopCalls).toBe(prevCheerStops + 1);
    expect(prevSoloCueGain.gain.value).toBe(0);

    h.advanceMs(3000);
    const srcBeforePreview = h.ctx.bufferSources.length;
    h.audio.previewPresentDelivery(4, 3);
    expect(h.ctx.bufferSources.length).toBe(srcBeforePreview + 2);
    const previewPaperSrc = h.ctx.bufferSources[srcBeforePreview]!;
    const previewCheerSrc = h.ctx.bufferSources[srcBeforePreview + 1]!;
    expect(previewCheerSrc.buffer!.length).toBeGreaterThanOrEqual(70100);
    expect(previewCheerSrc.buffer!.length).toBeLessThanOrEqual(70400);
    expect(previewCheerSrc.startedAt).toBeCloseTo((previewPaperSrc.startedAt ?? 0) + 0.08, 3);
    const previewDur = (previewPaperSrc.stoppedAt ?? 0) - (previewPaperSrc.startedAt ?? 0) - 0.02;
    expect(previewDur).toBeCloseTo(1.15, 2);

    h.audio.dispose();
  });

  it('never falls back from child_solo to multi-child chorus when soloCheerSamples are pending or missing, and awaits preload on first previewPresentDelivery()', async () => {
    // 1. Solo URL returns 404 while group chorus decodes -> child_solo plays ONLY paper (zero group chorus leak)
    const missingSolo = createHarness({
      sampleManifest: {
        children_cheer: ['/skigame/assets/children_cheer_1.mp3'],
      },
      soloCheerSamples: ['/skigame/assets/child_cheer_solo_missing.mp3'],
      deliveryPaperSamples: ['/skigame/assets/deliver_paper_1.mp3'],
      fetchFn: async (url: string) => ({
        ok: !url.includes('solo_missing'),
        async arrayBuffer() {
          return new ArrayBuffer(url.includes('paper') ? 132300 : 70101);
        },
      }),
    });
    missingSolo.audio.unlock();
    await missingSolo.audio.whenSamplesReady();
    const srcBeforeMissing = missingSolo.ctx.bufferSources.length;
    missingSolo.eventBus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'child_solo',
      countDelivered: 1,
      pointsAwarded: 100,
      totalScore: 100,
      timeBonusSec: 1,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
    });
    expect(missingSolo.ctx.bufferSources.length).toBe(srcBeforeMissing + 1);
    expect(missingSolo.ctx.bufferSources[srcBeforeMissing]!.buffer!.length).toBe(132300);
    missingSolo.audio.dispose();

    // 2. Clicking previewPresentDelivery(1, 1) before preload completes waits and then plays the solo voice
    let releaseFetch!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    const fetchOrder: string[] = [];
    const deferred = createHarness({
      sampleManifest: {
        children_cheer: ['/skigame/assets/children_cheer_1.mp3'],
      },
      soloCheerSamples: ['/skigame/assets/child_cheer_solo_1.mp3'],
      deliveryPaperSamples: ['/skigame/assets/deliver_paper_1.mp3'],
      handbellSamples: [{ url: '/skigame/assets/alpine_bell.mp3', rootHz: 372 }],
      fetchFn: async (url: string) => {
        fetchOrder.push(url);
        await gate;
        return {
          ok: true,
          async arrayBuffer() {
            return new ArrayBuffer(url.includes('solo') ? 35101 : url.includes('paper') ? 132300 : 70101);
          },
        };
      },
    });
    const srcBeforeClick = deferred.ctx.bufferSources.length;
    deferred.audio.previewPresentDelivery(1, 1);
    // Solo and paper are enqueued BEFORE group/handbell
    expect(fetchOrder[0]).toContain('child_cheer_solo_1');
    expect(fetchOrder[1]).toContain('deliver_paper_1');
    // Not played prematurely while preload is pending (only silent unlock + 2 continuous loops)
    expect(deferred.ctx.bufferSources.length).toBe(srcBeforeClick + 3);
    releaseFetch();
    await deferred.audio.whenSamplesReady();
    // Flush the chained .then(playNow) microtask
    await Promise.resolve();
    expect(deferred.ctx.bufferSources.length).toBe(srcBeforeClick + 5);
    expect(deferred.ctx.bufferSources.at(-1)!.buffer!.length).toBe(35101);
    deferred.audio.dispose();
  });

  it('plays a random CC0 fanfare on GOAL_REACHED, previews fanfares 0/1/2 without overlap, and stops cleanly on reset', async () => {
    const mockLengths: Record<string, number> = {
      '/skigame/assets/fanfare_1.mp3': 286650,
      '/skigame/assets/fanfare_2.mp3': 158760,
      '/skigame/assets/fanfare_3.mp3': 176400,
    };
    const h = createHarness({
      fanfareSamples: [
        '/skigame/assets/fanfare_1.mp3',
        '/skigame/assets/fanfare_2.mp3',
        '/skigame/assets/fanfare_3.mp3',
      ],
      fetchFn: async (url: string) => ({
        ok: true,
        async arrayBuffer() {
          return new ArrayBuffer(mockLengths[url] ?? 158760);
        },
      }),
    });
    h.audio.unlock();
    await h.audio.whenSamplesReady();
    expect(h.ctx.decodeCalls).toBe(3);

    // GOAL_REACHED plays one of the 3 decoded fanfare BufferSources (0 procedural oscillators)
    const oscBefore = h.ctx.oscillators.length;
    const srcBefore = h.ctx.bufferSources.length;
    const gainsBefore = h.ctx.gains.length;
    h.eventBus.emit('GOAL_REACHED', {
      levelNumber: 2,
      levelName: 'Sunlit Ridge',
      isCampaignFinale: false,
      levelScore: 1000,
      totalScore: 2000,
      levelDelivered: 5,
      timeRemainingSec: 18,
    });
    expect(h.ctx.oscillators.length).toBe(oscBefore);
    expect(h.ctx.bufferSources.length).toBe(srcBefore + 1);
    expect(h.ctx.gains[gainsBefore]!.gain.value).toBeCloseTo(0.136, 4);
    const goalLen = h.ctx.bufferSources[srcBefore]!.buffer!.length;
    expect([286650, 158760, 176400]).toContain(goalLen);

    // previewChapterFanfare(0), (1), (2) play exact variants and stop the previous preview cleanly
    h.audio.previewChapterFanfare(0);
    const src0 = h.ctx.bufferSources.at(-1)!;
    const gain0 = h.ctx.gains.at(-1)!;
    expect(src0.buffer!.length).toBe(286650);

    const stopsBefore1 = src0.stopCalls;
    h.audio.previewChapterFanfare(1);
    expect(src0.stopCalls).toBe(stopsBefore1 + 1);
    expect(gain0.gain.value).toBe(0);
    const src1 = h.ctx.bufferSources.at(-1)!;
    expect(src1.buffer!.length).toBe(158760);

    const stopsBefore2 = src1.stopCalls;
    h.audio.previewChapterFanfare(2);
    expect(src1.stopCalls).toBe(stopsBefore2 + 1);
    const src2 = h.ctx.bufferSources.at(-1)!;
    expect(src2.buffer!.length).toBe(176400);

    // resetRunState() stops the in-flight fanfare cleanly
    const stopsBeforeReset = src2.stopCalls;
    h.audio.resetRunState(3);
    expect(src2.stopCalls).toBe(stopsBeforeReset + 1);
    h.audio.dispose();
  });

  it('preloads alpine_bell.mp3, selects nearest root for multi-root pitched samples, routes bell cues through stereo ConvolverNode reverb, fades/stops on reset, and degrades dry without Convolver', async () => {
    const fetchByUrl = async (url: string) => ({
      ok: true,
      async arrayBuffer() {
        const bytes = url.includes('low') ? 262 : url.includes('high') ? 587 : 372;
        return new ArrayBuffer(bytes);
      },
    });
    const bellSamples: readonly PitchedSampleSpec[] = [
      { url: '/skigame/assets/alpine_bell.mp3', rootHz: 372.0 },
    ];

    const h = createHarness({ handbellSamples: bellSamples, fetchFn: fetchByUrl });
    h.audio.unlock();
    await h.audio.whenSamplesReady();

    expect(h.ctx.decodeCalls).toBe(1);
    expect(h.ctx.convolvers.length).toBe(1);
    expect(h.ctx.convolvers[0]!.buffer?.numberOfChannels).toBe(2);

    // chapter_fanfare (wedding church-bell peal) uses 18 decoded BufferSources (zero procedural oscillators) and stops cleanly on reset
    const oscBeforeFanfare = h.ctx.oscillators.length;
    const srcBeforeFanfare = h.ctx.bufferSources.length;
    const gainsBeforeFanfare = h.ctx.gains.length;
    h.eventBus.emit('GOAL_REACHED', {
      levelNumber: 1,
      levelName: 'Meadow',
      isCampaignFinale: false,
      levelScore: 500,
      totalScore: 500,
      levelDelivered: 4,
      timeRemainingSec: 20,
    });
    expect(h.ctx.oscillators.length).toBe(oscBeforeFanfare);
    expect(h.ctx.bufferSources.length).toBe(srcBeforeFanfare + 18);
    // First note is D5 (587.33 Hz)
    const firstFanfareSrc = h.ctx.bufferSources[srcBeforeFanfare]!;
    expect(firstFanfareSrc.buffer?.length).toBe(372);
    expect(firstFanfareSrc.playbackRate.value).toBeCloseTo(587.33 / 372.0, 3);

    const cueGain = h.ctx.gains[gainsBeforeFanfare]!;
    h.audio.resetRunState(2);
    expect(cueGain.disconnected).toBe(false);
    expect(cueGain.gain.cancelledCount).toBeGreaterThanOrEqual(1);
    expect(cueGain.gain.value).toBe(0);
    expect(firstFanfareSrc.stopCalls).toBe(2); // initial scheduled stop + reset stop
    h.audio.dispose();

    // Multi-root nearest-sample selection stays covered with 2 pitched roots on chapter_fanfare
    const multi = createHarness({
      handbellSamples: [
        { url: '/skigame/assets/low.mp3', rootHz: 261.63 },
        { url: '/skigame/assets/high.mp3', rootHz: 587.33 },
      ],
      fetchFn: fetchByUrl,
    });
    multi.audio.unlock();
    await multi.audio.whenSamplesReady();
    const multiSrcBefore = multi.ctx.bufferSources.length;
    multi.eventBus.emit('GOAL_REACHED', {
      levelNumber: 1,
      levelName: 'Meadow',
      isCampaignFinale: false,
      levelScore: 500,
      totalScore: 500,
      levelDelivered: 4,
      timeRemainingSec: 20,
    });
    // First note D5 (587.33 Hz) -> exact high root (587.33 Hz)
    const multiFirstSrc = multi.ctx.bufferSources[multiSrcBefore]!;
    expect(multiFirstSrc.buffer?.length).toBe(587);
    expect(multiFirstSrc.playbackRate.value).toBeCloseTo(1.0, 3);
    // Low tenor note G3 (196.0 Hz, index 16) -> nearest low root (261.63 Hz)
    const multiTenorSrc = multi.ctx.bufferSources[multiSrcBefore + 16]!;
    expect(multiTenorSrc.buffer?.length).toBe(262);
    expect(multiTenorSrc.playbackRate.value).toBeCloseTo(196.0 / 261.63, 3);
    multi.audio.dispose();

    // Without ConvolverNode support, bell cues degrade cleanly to dry output
    const dry = createHarness({
      handbellSamples: bellSamples,
      fetchFn: fetchByUrl,
      ctxOptions: { supportConvolver: false },
    });
    dry.audio.unlock();
    await dry.audio.whenSamplesReady();
    expect(dry.ctx.convolvers.length).toBe(0);
    const drySrcBefore = dry.ctx.bufferSources.length;
    dry.eventBus.emit('GOAL_REACHED', {
      levelNumber: 1,
      levelName: 'Meadow',
      isCampaignFinale: false,
      levelScore: 500,
      totalScore: 500,
      levelDelivered: 4,
      timeRemainingSec: 20,
    });
    expect(dry.ctx.bufferSources.length).toBe(drySrcBefore + 18);
    dry.audio.dispose();
  });

  it('handles mute ramp, muted one-shot skip, needsGestureUnlock, setSuspended, Safari interrupted recovery, and clean dispose()', () => {
    const { audio, ctx, eventBus } = createHarness({ initialMuted: false });
    expect(audio.needsGestureUnlock()).toBe(true);
    audio.unlock();
    expect(audio.needsGestureUnlock()).toBe(false);
    const { masterGain, skiGlideGain } = getBusNodes(ctx);

    expect(masterGain.gain.value).toBe(1);

    // Mute ramps masterGain smoothly to 0 and skips ephemeral one-shot node allocations
    audio.setMuted(true);
    expect(audio.isMuted()).toBe(true);
    expect(masterGain.gain.value).toBe(0);
    expect(masterGain.gain.setTargetCalls.at(-1)?.timeConstant).toBeCloseTo(0.015, 5);

    const oscBeforeMutedOneshot = ctx.oscillators.length;
    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_classic',
      worldX: 0,
      worldY: 0,
      worldZ: 0,
      lockedPoints: 200,
      timeBonusSec: 3,
      isGlowing: true,
      carriedCount: 2,
      maxCapacity: 12,
    });
    expect(ctx.oscillators.length).toBe(oscBeforeMutedOneshot);

    // Continuous synths still track gameplay state while muted so unmuting restores instantly
    audio.sync(
      createStubSimState({ skierState: 'skiing', currSkier: { speed: 16, grounded: true } }),
      'playing',
      1 / 60,
    );
    expect(skiGlideGain.gain.value).toBeGreaterThan(0.014);

    // Unmute ramps masterGain back to 1 and re-enables one-shots
    audio.setMuted(false);
    expect(audio.isMuted()).toBe(false);
    expect(masterGain.gain.value).toBe(1);
    eventBus.emit('GOLDEN_GLOW_ACTIVATED', {
      source: 'slalom_gate',
      durationSec: 6,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
    });
    expect(ctx.oscillators.length).toBeGreaterThan(oscBeforeMutedOneshot);

    // Tab hide suspends context & ramps masterGain to 0
    audio.setSuspended(true);
    expect(ctx.suspendCalls).toBe(1);
    expect(ctx.state).toBe('suspended');
    expect(audio.needsGestureUnlock()).toBe(true);
    expect(masterGain.gain.value).toBe(0);

    // Tab show resumes context & restores masterGain
    audio.setSuspended(false);
    expect(ctx.resumeCalls).toBe(2);
    expect(ctx.state).toBe('running');
    expect(audio.needsGestureUnlock()).toBe(false);
    expect(masterGain.gain.value).toBe(1);

    // Safari 'interrupted' state triggers automatic resume recovery
    ctx.triggerStateChange('interrupted');
    expect(ctx.resumeCalls).toBe(3);
    expect(ctx.state).toBe('running');

    // Dispose unsubscribes EventBus, stops loops, and closes AudioContext
    expect(eventBus.listenerCount()).toBeGreaterThan(0);
    audio.dispose();
    expect(audio.needsGestureUnlock()).toBe(false);
    expect(eventBus.listenerCount()).toBe(0);
    expect(ctx.closeCalls).toBe(1);
    expect(ctx.state).toBe('closed');
    expect(ctx.bufferSources[1]!.stopCalls).toBe(1); // ski loop stopped
    expect(ctx.bufferSources[2]!.stopCalls).toBe(1); // heli loop stopped
    expect(ctx.oscillators[0]!.stopCalls).toBe(1); // heli LFO stopped
    expect(ctx.oscillators[1]!.stopCalls).toBe(1); // heli turbine stopped
  });

  it('supports per-sound volume scaling, clamping, zero-muting, fanfare filtering, and mixer previews', async () => {
    const h = createHarness({
      soundVolumes: { ski_land: 1.5, impact_wipeout: 5.0, push_off: -1.0 },
      fanfareSamples: ['f0.mp3', 'f1.mp3', 'f2.mp3'],
      deliveryPaperSamples: ['paper.mp3'],
      soloCheerSamples: ['solo0.mp3', 'solo1.mp3'],
      sampleManifest: { children_cheer: ['group0.mp3', 'group1.mp3'] },
      fetchFn: async (url) => ({
        ok: true,
        arrayBuffer: async () => new TextEncoder().encode(url).buffer,
      }),
    });
    h.audio.unlock();
    await h.audio.whenSamplesReady();

    expect(h.audio.getSoundVolume('ski_land')).toBeCloseTo(1.5, 5);
    expect(h.audio.getSoundVolume('impact_wipeout')).toBe(2.0);
    expect(h.audio.getSoundVolume('push_off')).toBe(0);
    expect(h.audio.getSoundVolumes().ski_glide).toBe(1.0);

    // Zero volume skips allocating oscillators
    const oscBeforePush = h.ctx.oscillators.length;
    h.audio.previewPushOff();
    expect(h.ctx.oscillators.length).toBe(oscBeforePush);

    // Restoring volume plays push_off preview
    h.audio.setSoundVolume('push_off', 1.2);
    h.audio.previewPushOff();
    expect(h.ctx.oscillators.length).toBeGreaterThan(oscBeforePush);

    // Continuous loop volume scaling (ski_glide, ski_carve, heli_rotor)
    const { skiGlideGain, skiCarveGain, heliOutputGain, masterGain } = getBusNodes(h.ctx);
    h.audio.sync(
      createStubSimState({
        skierState: 'skiing',
        currSkier: { speed: 16, grounded: true, carveAngleRad: 0.6 },
      }),
      'playing',
      1 / 60,
    );
    const baseGlide = skiGlideGain.gain.value;
    const baseCarve = skiCarveGain.gain.value;
    expect(baseGlide).toBeGreaterThan(0);
    expect(baseCarve).toBeGreaterThan(0);

    h.audio.setSoundVolume('ski_glide', 0);
    h.audio.setSoundVolume('ski_carve', 0.5);
    h.audio.sync(
      createStubSimState({
        skierState: 'skiing',
        currSkier: { speed: 16, grounded: true, carveAngleRad: 0.6 },
      }),
      'playing',
      1 / 60,
    );
    expect(skiGlideGain.gain.value).toBe(0);
    expect(skiCarveGain.gain.value).toBeCloseTo(baseCarve * 0.5, 4);

    // Heli rotor volume scaling
    h.audio.setSoundVolume('heli_rotor', 0.5);
    h.audio.sync(
      createStubSimState({
        skierState: 'airlift',
        currCamera: { posX: 0, posY: 0, posZ: 0 },
        airlift: { active: true, phase: 'transit', phaseProgress: 0.5, heliX: 0, heliY: 12, heliZ: 0 },
      }),
      'playing',
      1 / 60,
    );
    expect(heliOutputGain.gain.value).toBeCloseTo(0.2, 4);

    // Master volume adjustment
    h.audio.setMasterVolume(0.75);
    expect(h.audio.getMasterVolume()).toBeCloseTo(0.75, 5);
    expect(masterGain.gain.value).toBeCloseTo(0.75, 5);

    // Independent delivery modes (paper only vs solo cheer clip vs group cheer clip)
    h.audio.setSoundVolume('deliver_paper', 1.25);
    const srcBeforePaperOnly = h.ctx.bufferSources.length;
    h.audio.previewPresentDelivery(4, 1, 'paper');
    expect(h.ctx.bufferSources.length).toBe(srcBeforePaperOnly + 1);

    const srcBeforeSolo = h.ctx.bufferSources.length;
    h.audio.previewPresentDelivery(4, 1, 'cheer', 1);
    expect(h.ctx.bufferSources.length).toBe(srcBeforeSolo + 1);

    // Fanfare filtering restricts random playback to enabled indices
    h.audio.setEnabledFanfareIndices([2]);
    const srcBeforeFanfare = h.ctx.bufferSources.length;
    h.audio.previewChapterFanfare(undefined);
    expect(h.ctx.bufferSources.length).toBe(srcBeforeFanfare + 1);

    // stopAllPreviews silences loops cleanly
    h.audio.stopAllPreviews();
    expect(heliOutputGain.gain.value).toBe(0);

    // resetSoundVolumes restores every key to 1.0
    h.audio.resetSoundVolumes();
    expect(h.audio.getSoundVolume('ski_land')).toBe(1.0);
    expect(h.audio.getSoundVolume('ski_glide')).toBe(1.0);
    expect(h.audio.getSoundVolume('deliver_paper')).toBe(1.0);

    // Smoke-test remaining preview helpers
    expect(() => h.audio.previewSkiLand(20, 'ice')).not.toThrow();
    expect(() => h.audio.previewImpactStumble()).not.toThrow();
    expect(() => h.audio.previewImpactWipeout()).not.toThrow();
    expect(() => h.audio.previewGoldenGlow()).not.toThrow();
    expect(() => h.audio.previewClockTick(0.8, true)).not.toThrow();
    expect(() => h.audio.previewTimeoutWhiteout()).not.toThrow();

    h.audio.dispose();
  });

  it('preloads golden_glow samples, defaults to harp_pluck at calibrated 0.098 gain, stops overlaps, and waits for preload', async () => {
    const mockLengths: Record<string, number> = {
      '/skigame/assets/glow_celesta.mp3': 50715,
      '/skigame/assets/glow_wind.mp3': 47628,
      '/skigame/assets/glow_sleigh.mp3': 46746,
      '/skigame/assets/glow_harp.mp3': 48510,
    };
    const h = createHarness({
      goldenGlowSamples: {
        celesta_gliss: '/skigame/assets/glow_celesta.mp3',
        wind_chime: '/skigame/assets/glow_wind.mp3',
        sleigh_chime: '/skigame/assets/glow_sleigh.mp3',
        harp_pluck: '/skigame/assets/glow_harp.mp3',
      },
      fetchFn: async (url: string) => ({
        ok: true,
        async arrayBuffer() {
          return new ArrayBuffer(mockLengths[url] ?? 48000);
        },
      }),
    });
    expect(h.audio.getGoldenGlowPreset()).toBe('harp_pluck');
    h.audio.unlock();
    await h.audio.whenSamplesReady();
    expect(h.ctx.decodeCalls).toBe(4);

    // Default 'harp_pluck' plays decoded harp sample at calibrated 0.098 gain with 0 oscillators
    const oscBeforeHarp = h.ctx.oscillators.length;
    const srcBeforeHarp = h.ctx.bufferSources.length;
    const gainsBeforeHarp = h.ctx.gains.length;
    h.eventBus.emit('GOLDEN_GLOW_ACTIVATED', {
      source: 'slalom_gate',
      durationSec: 6,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
    });
    expect(h.ctx.oscillators.length).toBe(oscBeforeHarp);
    expect(h.ctx.bufferSources.length).toBe(srcBeforeHarp + 1);
    expect(h.ctx.bufferSources[srcBeforeHarp]!.buffer!.length).toBe(48510);
    expect(h.ctx.gains[gainsBeforeHarp]!.gain.value).toBeCloseTo(0.098, 4);

    // Switching to 'synth' uses procedural oscillators and zero new BufferSources
    h.advanceMs(600);
    h.audio.setGoldenGlowPreset('synth');
    expect(h.audio.getGoldenGlowPreset()).toBe('synth');
    const oscBeforeSynth = h.ctx.oscillators.length;
    const srcBeforeSynth = h.ctx.bufferSources.length;
    h.eventBus.emit('GOLDEN_GLOW_ACTIVATED', {
      source: 'slalom_gate',
      durationSec: 6,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
    });
    expect(h.ctx.oscillators.length).toBeGreaterThan(oscBeforeSynth);
    expect(h.ctx.bufferSources.length).toBe(srcBeforeSynth);

    // Switching to 'celesta_gliss' plays decoded sample at calibrated 0.098 gain with 0 oscillators
    h.advanceMs(600);
    h.audio.setGoldenGlowPreset('celesta_gliss');
    expect(h.audio.getGoldenGlowPreset()).toBe('celesta_gliss');
    const oscBeforeSample = h.ctx.oscillators.length;
    const srcBeforeSample = h.ctx.bufferSources.length;
    const gainsBeforeSample = h.ctx.gains.length;
    h.eventBus.emit('GOLDEN_GLOW_ACTIVATED', {
      source: 'slalom_gate',
      durationSec: 6,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
    });
    expect(h.ctx.oscillators.length).toBe(oscBeforeSample);
    expect(h.ctx.bufferSources.length).toBe(srcBeforeSample + 1);
    expect(h.ctx.bufferSources[srcBeforeSample]!.buffer!.length).toBe(50715);
    expect(h.ctx.gains[gainsBeforeSample]!.gain.value).toBeCloseTo(0.098, 4);

    // Rapid previewGoldenGlow cuts the previous sample cleanly (no overlap)
    h.audio.previewGoldenGlow('wind_chime');
    const windSrc = h.ctx.bufferSources.at(-1)!;
    const windGain = h.ctx.gains.at(-1)!;
    expect(windSrc.buffer!.length).toBe(47628);

    const stopsBeforeNext = windSrc.stopCalls;
    h.audio.previewGoldenGlow('harp_pluck');
    expect(windSrc.stopCalls).toBe(stopsBeforeNext + 1);
    expect(windGain.gain.value).toBe(0);
    const harpSrc = h.ctx.bufferSources.at(-1)!;
    expect(harpSrc.buffer!.length).toBe(48510);

    // resetRunState cuts active golden_glow sample cleanly
    const stopsBeforeReset = harpSrc.stopCalls;
    h.audio.resetRunState(2);
    expect(harpSrc.stopCalls).toBe(stopsBeforeReset + 1);

    // Switching back to 'synth' falls back cleanly to synth oscillators
    h.audio.previewGoldenGlow('synth');
    expect(h.ctx.oscillators.length).toBeGreaterThan(oscBeforeSample);
    h.audio.dispose();

    // Deferred previewGoldenGlow waits for preload before playing non-synth sample
    let releaseFetch!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    const deferred = createHarness({
      initialGoldenGlowPreset: 'sleigh_chime',
      goldenGlowSamples: { sleigh_chime: '/skigame/assets/glow_sleigh.mp3' },
      fetchFn: async () => {
        await gate;
        return { ok: true, async arrayBuffer() { return new ArrayBuffer(46746); } };
      },
    });
    const srcBeforeClick = deferred.ctx.bufferSources.length;
    deferred.audio.previewGoldenGlow('sleigh_chime');
    // Only silent unlock + 2 continuous loops while pending
    expect(deferred.ctx.bufferSources.length).toBe(srcBeforeClick + 3);
    releaseFetch();
    await deferred.audio.whenSamplesReady();
    await Promise.resolve();
    expect(deferred.ctx.bufferSources.length).toBe(srcBeforeClick + 4);
    expect(deferred.ctx.bufferSources.at(-1)!.buffer!.length).toBe(46746);
    deferred.audio.dispose();
  });

  it('preloads timeout_whiteout samples, defaults to alpine_horn, preserves echo across timeout swap, choreographs whiteout_angels, and schedules full preview', async () => {
    const mockLengths: Record<string, number> = {
      '/skigame/assets/to_vespers.mp3': 110250,
      '/skigame/assets/to_harp.mp3': 101430,
      '/skigame/assets/to_horn.mp3': 110250,
      '/skigame/assets/to_box.mp3': 99225,
      '/skigame/assets/to_swell.mp3': 209475,
    };
    const h = createHarness({
      timeoutWhiteoutSamples: {
        vespers_bell: '/skigame/assets/to_vespers.mp3',
        harp_sigh: '/skigame/assets/to_harp.mp3',
        alpine_horn: '/skigame/assets/to_horn.mp3',
        music_box: '/skigame/assets/to_box.mp3',
        whiteout_swell: '/skigame/assets/to_swell.mp3',
      },
      fetchFn: async (url: string) => ({
        ok: true,
        async arrayBuffer() {
          return new ArrayBuffer(mockLengths[url] ?? 110250);
        },
      }),
    });
    expect(h.audio.getTimeoutSoundPreset()).toBe('alpine_horn');
    h.audio.unlock();
    await h.audio.whenSamplesReady();
    expect(h.ctx.decodeCalls).toBe(5);

    const baseState = createStubSimState({ worldGeneration: 1 });
    h.audio.sync(baseState, 'playing', 1 / 60);

    // 1. Default LEVEL_TIMED_OUT plays alpine_horn at calibrated 0.14 gain with 0 oscillators
    const oscBeforeHorn = h.ctx.oscillators.length;
    const srcBeforeHorn = h.ctx.bufferSources.length;
    const gainsBeforeHorn = h.ctx.gains.length;
    h.eventBus.emit('LEVEL_TIMED_OUT', {
      levelNumber: 1,
      attemptNumber: 1,
      revertedScore: 100,
    });
    expect(h.ctx.oscillators.length).toBe(oscBeforeHorn);
    expect(h.ctx.bufferSources.length).toBe(srcBeforeHorn + 1);
    const hornSrc = h.ctx.bufferSources[srcBeforeHorn]!;
    expect(hornSrc.buffer!.length).toBe(110250);
    expect(h.ctx.gains[gainsBeforeHorn]!.gain.value).toBeCloseTo(0.14, 4);

    // 2. Timeout world swap (worldGeneration 1 -> 2, kind: 'timeout', phase: 'hold', angelPhase: 'descending')
    //    preserves the fading Alpine Horn AND immediately triggers whiteout_angels (whiteout_swell)
    const hornStopsBeforeSwap = hornSrc.stopCalls;
    const srcBeforeAngels = h.ctx.bufferSources.length;
    const gainsBeforeAngels = h.ctx.gains.length;
    const holdState: ReadonlySimState = {
      ...baseState,
      worldGeneration: 2,
      campaign: {
        ...baseState.campaign,
        transition: {
          ...baseState.campaign.transition,
          active: true,
          theme: 'whiteout_angels',
          kind: 'timeout',
          phase: 'hold',
          angelPhase: 'descending',
        },
      },
    };
    h.audio.sync(holdState, 'playing', 1 / 60);
    expect(hornSrc.stopCalls).toBe(hornStopsBeforeSwap);
    expect(h.ctx.bufferSources.length).toBe(srcBeforeAngels + 1);
    const angelsSrc = h.ctx.bufferSources[srcBeforeAngels]!;
    expect(angelsSrc.buffer!.length).toBe(209475);
    expect(h.ctx.gains[gainsBeforeAngels]!.gain.value).toBeCloseTo(0.14, 4);

    // 3. Pause & resume mid-descent does NOT re-trigger whiteout_angels
    const srcBeforePause = h.ctx.bufferSources.length;
    h.audio.sync({ ...holdState, paused: true }, 'paused', 1 / 60);
    h.audio.sync(holdState, 'playing', 1 / 60);
    expect(h.ctx.bufferSources.length).toBe(srcBeforePause);

    // 4. Eager push-off (active: false, phase: 'none', angelPhase: 'departing') does NOT stop whiteout_angels
    const angelsStopsBeforeDepart = angelsSrc.stopCalls;
    h.audio.sync(
      {
        ...holdState,
        campaign: {
          ...holdState.campaign,
          transition: {
            ...holdState.campaign.transition,
            active: false,
            phase: 'none',
            angelPhase: 'departing',
          },
        },
      },
      'playing',
      1 / 60,
    );
    expect(angelsSrc.stopCalls).toBe(angelsStopsBeforeDepart);

    // 5. Angels disappearing (angelPhase: 'none') stops whiteout_angels cleanly
    h.audio.sync(
      {
        ...holdState,
        campaign: {
          ...holdState.campaign,
          transition: {
            ...holdState.campaign.transition,
            active: false,
            phase: 'none',
            angelPhase: 'none',
          },
        },
      },
      'playing',
      1 / 60,
    );
    expect(angelsSrc.stopCalls).toBe(angelsStopsBeforeDepart + 1);

    // 6. Non-timeout worldGeneration reset stops active cues cleanly
    h.advanceMs(2700);
    h.eventBus.emit('LEVEL_TIMED_OUT', {
      levelNumber: 1,
      attemptNumber: 2,
      revertedScore: 100,
    });
    const secondHornSrc = h.ctx.bufferSources.at(-1)!;
    const secondHornStopsBefore = secondHornSrc.stopCalls;
    h.audio.sync(
      createStubSimState({ worldGeneration: 3 }),
      'playing',
      1 / 60,
    );
    expect(secondHornSrc.stopCalls).toBe(secondHornStopsBefore + 1);

    // 7. Rapid previewTimeoutWhiteout cuts previous cue cleanly (synth -> sample and sample -> sample)
    h.audio.previewTimeoutWhiteout('synth');
    const synthOsc = h.ctx.oscillators.at(-1)!;
    const synthStopsBefore = synthOsc.stopCalls;
    h.audio.previewTimeoutWhiteout('harp_sigh');
    expect(synthOsc.stopCalls).toBe(synthStopsBefore + 1);

    const harpSrc = h.ctx.bufferSources.at(-1)!;
    const harpGain = h.ctx.gains.at(-1)!;
    expect(harpSrc.buffer!.length).toBe(101430);
    const harpStopsBefore = harpSrc.stopCalls;
    h.audio.previewTimeoutWhiteout('music_box');
    expect(harpSrc.stopCalls).toBe(harpStopsBefore + 1);
    expect(harpGain.gain.value).toBe(0);

    // 8. previewTimeoutSequence starts horn at t0 and schedules whiteout_angels at t0 + 1.45 s
    const seqBaseTime = h.ctx.currentTime;
    const srcBeforeSeq = h.ctx.bufferSources.length;
    h.audio.previewTimeoutSequence();
    expect(h.ctx.bufferSources.length).toBe(srcBeforeSeq + 2);
    const seqHorn = h.ctx.bufferSources[srcBeforeSeq]!;
    const seqAngels = h.ctx.bufferSources[srcBeforeSeq + 1]!;
    expect(seqHorn.buffer!.length).toBe(110250); // default preset stays alpine_horn (preview override does not mutate it)
    expect(seqHorn.startedAt).toBeCloseTo(seqBaseTime, 4);
    expect(seqAngels.buffer!.length).toBe(209475);
    expect(seqAngels.startedAt).toBeCloseTo(seqBaseTime + 1.45, 4);

    // stopAllPreviews stops both sequence cues cleanly
    const seqHornStops = seqHorn.stopCalls;
    const seqAngelsStops = seqAngels.stopCalls;
    h.audio.stopAllPreviews();
    expect(seqHorn.stopCalls).toBe(seqHornStops + 1);
    expect(seqAngels.stopCalls).toBe(seqAngelsStops + 1);

    // 9. LEVEL_CREVASSE_FALL plays alpine_horn and preserves echo across crevasse world swap
    h.advanceMs(2700);
    const srcBeforeCrevHorn = h.ctx.bufferSources.length;
    h.eventBus.emit('LEVEL_CREVASSE_FALL', {
      levelNumber: 5,
      attemptNumber: 1,
      revertedScore: 250,
    });
    expect(h.ctx.bufferSources.length).toBe(srcBeforeCrevHorn + 1);
    const crevHornSrc = h.ctx.bufferSources[srcBeforeCrevHorn]!;
    expect(crevHornSrc.buffer!.length).toBe(110250);
    const crevHornStopsBeforeSwap = crevHornSrc.stopCalls;
    const srcBeforeCrevAngels = h.ctx.bufferSources.length;
    h.audio.sync(
      {
        ...baseState,
        worldGeneration: 4,
        campaign: {
          ...baseState.campaign,
          transition: {
            ...baseState.campaign.transition,
            active: true,
            theme: 'whiteout_angels',
            kind: 'crevasse',
            phase: 'hold',
            angelPhase: 'descending',
          },
        },
      },
      'playing',
      1 / 60,
    );
    expect(crevHornSrc.stopCalls).toBe(crevHornStopsBeforeSwap);
    expect(h.ctx.bufferSources.length).toBe(srcBeforeCrevAngels + 1);
    expect(h.ctx.bufferSources[srcBeforeCrevAngels]!.buffer!.length).toBe(209475);
    h.audio.dispose();

    // Deferred previewTimeoutWhiteout waits for preload before playing non-synth sample
    let releaseFetch!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    const deferred = createHarness({
      initialTimeoutSoundPreset: 'whiteout_swell',
      timeoutWhiteoutSamples: { whiteout_swell: '/skigame/assets/to_swell.mp3' },
      fetchFn: async () => {
        await gate;
        return { ok: true, async arrayBuffer() { return new ArrayBuffer(209475); } };
      },
    });
    const srcBeforeClick = deferred.ctx.bufferSources.length;
    deferred.audio.previewTimeoutWhiteout('whiteout_swell');
    expect(deferred.ctx.bufferSources.length).toBe(srcBeforeClick + 3);
    releaseFetch();
    await deferred.audio.whenSamplesReady();
    await Promise.resolve();
    expect(deferred.ctx.bufferSources.length).toBe(srcBeforeClick + 4);
    expect(deferred.ctx.bufferSources.at(-1)!.buffer!.length).toBe(209475);
    deferred.audio.dispose();
  });

  it('synchronizes independent Left/Right M/N group children_cheer bursts with stereo panning, linear fade-out, Sact/Smax scaling, and clean stop isolation', async () => {
    const cheerLengths: Record<string, number> = {
      '/skigame/assets/children_cheer_1.mp3': 70101,
      '/skigame/assets/children_cheer_2.mp3': 70202,
      '/skigame/assets/children_cheer_3.mp3': 70303,
    };
    const S_MAX = 4500;
    const S_ACHIEVABLE = resolveGoalVillageEstimatedMaxScore(S_MAX, 2);
    const GOAL_SEED = 1337;
    const makeRng = () => {
      let seed = 42;
      return () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 0x100000000;
      };
    };

    const leftScratch = createGoalVillageCheerTimelineSample();
    const rightScratch = createGoalVillageCheerTimelineSample();
    const runGoalScenario = async (
      levelScore: number,
      durationSec: number,
      supportStereoPanner = true,
      levelNumber = 2,
    ) => {
      const h = createHarness({
        ctxOptions: { supportStereoPanner },
        sampleManifest: {
          children_cheer: Object.keys(cheerLengths),
        },
        fetchFn: async (url: string) => ({
          ok: true,
          async arrayBuffer() {
            return new ArrayBuffer(cheerLengths[url] ?? 70101);
          },
        }),
        randomFn: makeRng(),
      });
      h.audio.unlock();
      await h.audio.whenSamplesReady();

      const sideCheerRatio = computeGoalVillageSideCheerRatio(levelScore, S_MAX, levelNumber);
      let goalElapsedSec = 0;
      const dt = 0.05;
      const steps = Math.round(durationSec / dt);
      const triggers: Array<{
        leftActive: boolean;
        rightActive: boolean;
        pan: number | null;
        bufferLen: number;
      }> = [];
      let prevSrcCount = 0;
      let prevPanCount = 0;
      let prevLeftActive = false;
      let prevRightActive = false;
      let sawSingleSideStopIsolation = false;
      let latestState = createStubSimState({
        campaign: {
          active: true,
          inGoalStage: true,
          levelNumber,
          levelScore,
          levelMaxScore: S_MAX,
          goalStageElapsedSec: 0,
          goalStageSeed: GOAL_SEED,
        },
      });
      const sideSources: Record<'left' | 'right', Array<{ src: (typeof h.ctx.bufferSources)[number] }>> = {
        left: [],
        right: [],
      };
      for (let i = 0; i < steps; i++) {
        latestState = createStubSimState({
          elapsedSec: goalElapsedSec,
          campaign: {
            active: true,
            inGoalStage: true,
            levelNumber,
            levelScore,
            levelMaxScore: S_MAX,
            goalStageElapsedSec: goalElapsedSec,
            goalStageSeed: GOAL_SEED,
          },
        });
        sampleGoalVillageCheerTimeline(goalElapsedSec, GOAL_SEED, sideCheerRatio, leftScratch, -1);
        sampleGoalVillageCheerTimeline(goalElapsedSec, GOAL_SEED, sideCheerRatio, rightScratch, 1);
        const prevLeftStops = sideSources.left.map((e) => e.src.stopCalls);
        const prevRightStops = sideSources.right.map((e) => e.src.stopCalls);
        h.audio.sync(latestState, 'playing', dt);
        const currCheerSources = h.ctx.bufferSources.filter(
          (s) => s.buffer !== null && [70101, 70202, 70303].includes(s.buffer.length),
        );
        if (currCheerSources.length > prevSrcCount) {
          for (let j = prevSrcCount; j < currCheerSources.length; j++) {
            const panVal = supportStereoPanner
              ? (h.ctx.panners[prevPanCount + (j - prevSrcCount)]?.pan.value ?? null)
              : null;
            triggers.push({
              leftActive: leftScratch.active,
              rightActive: rightScratch.active,
              pan: panVal,
              bufferLen: currCheerSources[j]!.buffer!.length,
            });
            if (panVal !== null && panVal < 0) {
              sideSources.left.push({ src: currCheerSources[j]! });
            } else if (panVal !== null && panVal > 0) {
              sideSources.right.push({ src: currCheerSources[j]! });
            }
          }
          prevSrcCount = currCheerSources.length;
          prevPanCount = h.ctx.panners.length;
        }
        // Check that one side ending while the other is active does NOT prematurely stop the active side's source
        if (prevLeftActive && !leftScratch.active && rightScratch.active && prevRightStops.length > 0) {
          expect(
            prevRightStops.every((sc, idx) => sideSources.right[idx]!.src.stopCalls === sc),
          ).toBe(true);
          sawSingleSideStopIsolation = true;
        }
        if (prevRightActive && !rightScratch.active && leftScratch.active && prevLeftStops.length > 0) {
          expect(
            prevLeftStops.every((sc, idx) => sideSources.left[idx]!.src.stopCalls === sc),
          ).toBe(true);
          sawSingleSideStopIsolation = true;
        }
        prevLeftActive = leftScratch.active;
        prevRightActive = rightScratch.active;
        goalElapsedSec += dt;
        h.advanceMs(dt * 1000);
      }

      const cheerSources = h.ctx.bufferSources.filter(
        (s) => s.buffer !== null && [70101, 70202, 70303].includes(s.buffer.length),
      );
      const cheerGains = h.ctx.gains.filter((g) =>
        g.gain.rampCalls.some((c) => c.kind === 'linear' && c.value >= 0.07 && c.value <= 0.12),
      );
      const totalDurSec = cheerSources.reduce((sum, s) => {
        const stopAt = s.stoppedAt ?? 0;
        const startAt = s.startedAt ?? 0;
        return sum + Math.max(0, stopAt - startAt);
      }, 0);
      return {
        h,
        state: latestState,
        cheerSources,
        cheerGains,
        totalDurSec,
        triggers,
        sawSingleSideStopIsolation,
      };
    };

    // Score 0 -> zero cheer playback across 10s
    const zero = await runGoalScenario(0, 10);
    expect(zero.cheerSources).toHaveLength(0);
    zero.h.audio.dispose();

    // r = 0.25, 0.5, 1.0 of estimated max achievable -> strictly increasing total cheering duration & distinct Left/Right pans
    const low = await runGoalScenario(Math.round(0.25 * S_ACHIEVABLE), 30);
    const mid = await runGoalScenario(Math.round(0.5 * S_ACHIEVABLE), 30);
    const full = await runGoalScenario(S_ACHIEVABLE, 30);

    // Prompt arrival welcome: first cheer begins quickly (<= 0.80 s)
    expect(full.cheerSources[0]!.startedAt ?? 0).toBeGreaterThanOrEqual(
      GOAL_VILLAGE_CHEER_ENTRY_DELAY_SEC - 1e-6,
    );
    expect(full.cheerSources[0]!.startedAt ?? 0).toBeLessThanOrEqual(0.80);

    // Strict per-side lockstep & stereo panning (-0.45 left, +0.45 right)
    for (const sc of [low, mid, full]) {
      expect(sc.triggers.length).toBeGreaterThan(0);
      let sawLeft = false;
      let sawRight = false;
      for (const tr of sc.triggers) {
        if (tr.pan !== null && tr.pan < 0) {
          expect(tr.pan).toBeCloseTo(-GOAL_VILLAGE_CHEER_STEREO_PAN, 5);
          expect(tr.leftActive).toBe(true);
          sawLeft = true;
        } else {
          expect(tr.pan).toBeCloseTo(GOAL_VILLAGE_CHEER_STEREO_PAN, 5);
          expect(tr.rightActive).toBe(true);
          sawRight = true;
        }
      }
      expect(sawLeft).toBe(true);
      expect(sawRight).toBe(true);
    }

    expect(mid.totalDurSec).toBeGreaterThan(low.totalDurSec);
    expect(full.totalDurSec).toBeGreaterThan(mid.totalDurSec);
    expect(full.sawSingleSideStopIsolation).toBe(true);

    // Per-side audible gain >= 0.075 and smooth linear fade-out (no abrupt exponential cut)
    for (const g of full.cheerGains) {
      const peak = Math.max(...g.gain.rampCalls.map((c) => c.value));
      expect(peak).toBeGreaterThanOrEqual(0.075);
      const fadeOutRamp = g.gain.rampCalls[g.gain.rampCalls.length - 1]!;
      expect(fadeOutRamp.kind).toBe('linear');
      expect(fadeOutRamp.value).toBeCloseTo(0.0001, 5);
      expect(g.gain.rampCalls.some((c) => c.kind === 'exponential')).toBe(false);
    }
    // Finite burst final clip has generous linear fade-out >= 0.45s
    const lowFinalGain = low.cheerGains[low.cheerGains.length - 1]!;
    const lowFadeStart = lowFinalGain.gain.setValueCalls[lowFinalGain.gain.setValueCalls.length - 1]!.startTime;
    const lowFadeEnd = lowFinalGain.gain.rampCalls[lowFinalGain.gain.rampCalls.length - 1]!.endTime;
    expect(lowFadeEnd - lowFadeStart).toBeGreaterThanOrEqual(0.45);
    expect(lowFinalGain.gain.rampCalls[lowFinalGain.gain.rampCalls.length - 1]!.kind).toBe('linear');

    // No back-to-back clip repeats within each side
    for (const sideSign of [-1, 1]) {
      const sideClips = full.triggers.filter((tr) => tr.pan !== null && Math.sign(tr.pan) === sideSign);
      for (let i = 1; i < sideClips.length; i++) {
        expect(sideClips[i]!.bufferLen).not.toBe(sideClips[i - 1]!.bufferLen);
      }
    }

    // Leaving Goal Stage fades out smoothly (stopDelay >= 0.30s, not instant 50ms chop) and halts triggers
    const lastActive = full.cheerSources[full.cheerSources.length - 1]!;
    const stopsBeforeExit = lastActive.stopCalls;
    const exitNowSec = full.h.ctx.currentTime;
    const countBeforeExit = full.cheerSources.length;
    const exitState = createStubSimState({
      campaign: { active: true, inGoalStage: false, levelNumber: 3, levelScore: 0 },
    });
    full.h.audio.sync(exitState, 'playing', 0.05);
    expect(lastActive.stopCalls).toBeGreaterThan(stopsBeforeExit);
    expect((lastActive.stoppedAt ?? 0) - exitNowSec).toBeGreaterThanOrEqual(0.30);
    for (let i = 0; i < 40; i++) {
      full.h.audio.sync(exitState, 'playing', 0.05);
      full.h.advanceMs(50);
    }
    const countAfterExit = full.h.ctx.bufferSources.filter(
      (s) => s.buffer !== null && [70101, 70202, 70303].includes(s.buffer.length),
    ).length;
    expect(countAfterExit).toBe(countBeforeExit);
    low.h.audio.dispose();
    mid.h.audio.dispose();
    full.h.audio.dispose();

    // Pausing stops active cheer smoothly
    const paused = await runGoalScenario(S_MAX, 3);
    expect(paused.cheerSources.length).toBeGreaterThanOrEqual(1);
    const activeBeforePause = paused.cheerSources[paused.cheerSources.length - 1]!;
    const stopsBeforePause = activeBeforePause.stopCalls;
    const pauseNowSec = paused.h.ctx.currentTime;
    paused.h.audio.sync(paused.state, 'paused', 0.05);
    expect(activeBeforePause.stopCalls).toBeGreaterThan(stopsBeforePause);
    expect((activeBeforePause.stoppedAt ?? 0) - pauseNowSec).toBeGreaterThanOrEqual(0.30);
    paused.h.audio.dispose();

    // Muting stops active cheer smoothly
    const muted = await runGoalScenario(S_MAX, 3);
    expect(muted.cheerSources.length).toBeGreaterThanOrEqual(1);
    const activeBeforeMute = muted.cheerSources[muted.cheerSources.length - 1]!;
    const stopsBeforeMute = activeBeforeMute.stopCalls;
    muted.h.audio.setMuted(true);
    expect(activeBeforeMute.stopCalls).toBeGreaterThan(stopsBeforeMute);
    muted.h.audio.dispose();

    // Fallback without StereoPannerNode works cleanly centered
    const noPan = await runGoalScenario(S_MAX, 4, false);
    expect(noPan.cheerSources.length).toBeGreaterThanOrEqual(1);
    expect(noPan.h.ctx.panners).toHaveLength(0);
    noPan.h.audio.dispose();

    // Band calibration: identical raw ratio (0.4 * S_MAX) cheers longer on Ch 12 (jackalope 0.52) than Ch 1 (badger 0.80)
    const ch1SameScore = await runGoalScenario(Math.round(0.4 * S_MAX), 30, true, 1);
    const ch12SameScore = await runGoalScenario(Math.round(0.4 * S_MAX), 30, true, 12);
    expect(ch12SameScore.totalDurSec).toBeGreaterThan(ch1SameScore.totalDurSec);
    ch1SameScore.h.audio.dispose();
    ch12SameScore.h.audio.dispose();
  });

  it('tags fallback chapter fanfare so stopFanfareCues stops overlapping previews, and disconnects long cues on onended', async () => {
    const { audio, ctx, advanceMs } = createHarness();
    audio.unlock();
    await audio.whenSamplesReady();

    // No fanfare MP3s loaded -> procedural/handbell fallback path
    const oscBeforeFirst = ctx.oscillators.length;
    const srcBeforeFirst = ctx.bufferSources.length;
    const gainsBeforeFirst = ctx.gains.length;
    audio.previewChapterFanfare();
    const firstOscs = ctx.oscillators.slice(oscBeforeFirst);
    const firstSources = ctx.bufferSources.slice(srcBeforeFirst);
    const firstCueGain = ctx.gains[gainsBeforeFirst]!;
    expect(firstOscs.length).toBeGreaterThan(0);

    // Calling previewChapterFanfare() again calls stopFanfareCues(), stopping the first fallback fanfare
    advanceMs(50);
    const stopsBeforeSecond = firstOscs[0]!.stopCalls;
    audio.previewChapterFanfare();
    expect(firstOscs[0]!.stopCalls).toBeGreaterThan(stopsBeforeSecond);

    // Trigger resetRunState: cueGain remains connected during fade-out, then disconnects once all sources fire onended
    expect(firstCueGain.disconnected).toBe(false);
    audio.resetRunState(2);
    expect(firstCueGain.disconnected).toBe(false);
    for (const osc of firstOscs) {
      osc.onended?.();
    }
    for (const src of firstSources) {
      src.onended?.();
    }
    expect(firstCueGain.disconnected).toBe(true);
    expect(firstOscs[0]!.disconnected).toBe(true);

    audio.dispose();
  });

  it('scales skiSurfaceSynth continuously by contactWeight and applies bounded hold-through-cushion to ski_land', () => {
    const { audio, ctx, advanceMs } = createHarness();
    audio.unlock();
    const { skiGlideGain, skiCarveGain } = getBusNodes(ctx);

    // Full contact baseline
    audio.sync(
      createStubSimState({
        worldGeneration: 1,
        currSkier: { speed: 20, grounded: true, contactWeight: 1, carveAngleRad: 0.4 },
      }),
      'playing',
      1 / 60,
    );
    const fullGlide = skiGlideGain.gain.value;
    const fullCarve = skiCarveGain.gain.value;
    expect(fullGlide).toBeGreaterThan(0);
    expect(fullCarve).toBeGreaterThan(0);

    // Partial contact (grounded: false, contactWeight: 0.6) stays attenuated-active
    audio.sync(
      createStubSimState({
        worldGeneration: 1,
        currSkier: { speed: 20, grounded: false, contactWeight: 0.6, carveAngleRad: 0.4 },
      }),
      'playing',
      1 / 60,
    );
    expect(skiGlideGain.gain.value).toBeCloseTo(fullGlide * 0.6, 5);
    expect(skiCarveGain.gain.value).toBeCloseTo(fullCarve * 0.6, 5);

    // Full airtime (contactWeight: 0) silences both layers
    audio.sync(
      createStubSimState({
        worldGeneration: 1,
        currSkier: { speed: 20, grounded: false, contactWeight: 0, carveAngleRad: 0.4 },
      }),
      'playing',
      1 / 60,
    );
    expect(skiGlideGain.gain.value).toBe(0);
    expect(skiCarveGain.gain.value).toBe(0);

    // Bounded hold-through-cushion: real powder landing (0.16s true air + 0.08s cw=0.5) STILL fires ski_land
    advanceMs(300);
    audio.sync(
      createStubSimState({ worldGeneration: 1, currSkier: { grounded: true, contactWeight: 1, speed: 16 } }),
      'playing',
      1 / 60,
    );
    const oscBeforePowderLand = ctx.oscillators.length;
    audio.sync(
      createStubSimState({ worldGeneration: 1, currSkier: { grounded: false, contactWeight: 0, speed: 16 } }),
      'playing',
      0.16,
    );
    audio.sync(
      createStubSimState({ worldGeneration: 1, currSkier: { grounded: false, contactWeight: 0.5, speed: 16 } }),
      'playing',
      0.08,
    );
    audio.sync(
      createStubSimState({ worldGeneration: 1, currSkier: { grounded: true, contactWeight: 1, speed: 16 } }),
      'playing',
      1 / 60,
    );
    expect(ctx.oscillators.length).toBeGreaterThan(oscBeforePowderLand);

    // Sustained partial-contact skim (0.16s true air + 0.30s cw=0.6 >= 0.25s) clears stale air time and suppresses ski_land
    advanceMs(300);
    const oscBeforeSkimLand = ctx.oscillators.length;
    audio.sync(
      createStubSimState({ worldGeneration: 1, currSkier: { grounded: false, contactWeight: 0, speed: 16 } }),
      'playing',
      0.16,
    );
    audio.sync(
      createStubSimState({ worldGeneration: 1, currSkier: { grounded: false, contactWeight: 0.6, speed: 16 } }),
      'playing',
      0.30,
    );
    audio.sync(
      createStubSimState({ worldGeneration: 1, currSkier: { grounded: true, contactWeight: 1, speed: 16 } }),
      'playing',
      1 / 60,
    );
    expect(ctx.oscillators.length).toBe(oscBeforeSkimLand);

    // NaN contactWeight / NaN dt never corrupts audio timers or gains
    audio.sync(
      createStubSimState({
        worldGeneration: 1,
        currSkier: { grounded: false, contactWeight: Number.NaN, speed: 16 },
      }),
      'playing',
      Number.NaN,
    );
    expect(Number.isFinite((audio as unknown as { airborneSec: number }).airborneSec)).toBe(true);
    expect(Number.isFinite((audio as unknown as { cushionTimeSec: number }).cushionTimeSec)).toBe(true);

    audio.dispose();
  });
});
