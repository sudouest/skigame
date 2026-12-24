/// <reference types="vite/client" />
import initJolt from 'jolt-physics/wasm';
import joltWasmUrl from 'jolt-physics/jolt-physics.wasm.wasm?url';
import {
  AudioEngine,
  DEFAULT_DELIVERY_PAPER_SAMPLES,
  DEFAULT_HANDBELL_SAMPLES,
  DEFAULT_PICKUP_SAMPLES,
  DEFAULT_SAMPLE_MANIFEST,
  DEFAULT_SOLO_CHEER_SAMPLES,
  clearSavedAudioMutedPref,
  readSavedAudioMutedPref,
  writeSavedAudioMutedPref,
  type PickupSoundPreset,
  type UiSoundKind,
} from './audio';
import { CAMPAIGN_LEVEL_COUNT, PUSH_OFF_TUNING } from './content/campaignLevels';
import { DEFAULT_SKIER_ID } from './content/characters';
import { DEFAULT_ENTRY_STAGE_ID } from './content/stages';
import { EventBus } from './core/eventBus';
import { FIXED_DT, FixedLoop } from './core/fixedLoop';
import {
  InputManager,
  createInputFrameState,
  type MutableInputFrameState,
} from './core/input';
import { Profiler, type ProfilerSnapshot } from './core/profiler';
import { ScreenWakeLock } from './core/screenWakeLock';
import { ThreeRenderer } from './render/three';
import {
  createMutablePlayerIntent,
  type MutablePlayerIntent,
  type SimEventMap,
} from './sim/contracts';
import { JoltRuntime, type JoltModule } from './sim/physics/joltRuntime';
import {
  SkiSimulation,
  type QASeekFeature,
  type QAWhiteoutPhase,
  type TrailForkMode,
} from './sim/skiSimulation';
import {
  DevPanel,
  GameUI,
  clearAllSavedState,
  computeNextUnlockedChapter,
  createLeakCheckStatus,
  createRenderTelemetryStats,
  detectDeviceInputCapabilities,
  isChapterUnlocked,
  readHighestUnlockedChapter,
  readSavedDevModePref,
  readSavedSteeringPref,
  resolveAutoSteeringMode,
  resolveDevModeEnabled,
  writeHighestUnlockedChapter,
  writeSavedDevModePref,
  writeSavedSteeringPref,
  type BookOpenSource,
  type GameUICallbacks,
  type MutableLeakCheckStatus,
  type MutableRenderTelemetryStats,
  type OverlayMode,
  type SavedSteeringPref,
} from './ui';

const POINTER_DRAG_STEER_SCALE = 3.2;
const LEAK_CHECK_INTERVAL_SEC = 20.0;
const TELEMETRY_SAMPLE_INTERVAL_SEC = 0.2;

export interface SkiGameAppHandle {
  dispose(): void;
}

interface CaptureCameraSpec {
  readonly mode: 'skier-relative' | 'world';
  readonly offsetX: number;
  readonly offsetY: number;
  readonly offsetZ: number;
  readonly lookAtOffsetX: number;
  readonly lookAtOffsetY: number;
  readonly lookAtOffsetZ: number;
  readonly fovDeg?: number;
}

interface CaptureStepSpec {
  readonly ticks: number;
  readonly steer?: number;
  readonly brake?: boolean;
  readonly pushOff?: boolean;
}

interface CaptureScenarioInput {
  readonly id?: string;
  readonly seed?: number;
  readonly gameMode?: 'campaign' | 'endless' | 'sunset';
  readonly campaignLevel?: number;
  readonly startStageId?: string;
  readonly forkMode?: TrailForkMode;
  readonly skierId?: string;
  readonly overlayMode?: OverlayMode;
  readonly subpage?: 'none' | 'help' | 'settings';
  readonly devPanelOpen?: boolean;
  readonly debugDraw?: boolean;
  readonly telemetryVisible?: boolean;
  readonly clockElapsedRatio?: number;
  readonly blizzardEnabled?: boolean;
  readonly hideHud?: boolean;
  readonly jumpToGoalStage?: boolean;
  readonly seekFeature?: QASeekFeature;
  readonly targetDistanceOffsetM?: number;
  readonly carriedPresentsCount?: number;
  readonly goldenGlowSec?: number;
  readonly triggerStumble?: boolean;
  readonly triggerWipeout?: boolean;
  readonly triggerWhiteoutPhase?: QAWhiteoutPhase;
  readonly warmupSteps?: readonly CaptureStepSpec[];
  readonly strip?: {
    readonly frames: number;
    readonly stepTicksBetweenFrames: number;
    readonly steer?: number;
    readonly brake?: boolean;
  };
  readonly camera?: CaptureCameraSpec;
}

interface CaptureTelemetrySnapshot {
  readonly tickCount: number;
  readonly activeStageId: string;
  readonly skierId: string;
  readonly skierState: string;
  readonly posX: number;
  readonly posY: number;
  readonly posZ: number;
  readonly speed: number;
  readonly grounded: boolean;
  readonly sunsetProgress: number;
  readonly blizzardEnabled: boolean;
  readonly carriedCount: number;
  readonly overlayMode: string;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly activeChunks: number;
  readonly queuedChunks: number;
  readonly assetReady: boolean;
}

interface CaptureApplyResult {
  readonly ok: boolean;
  readonly seekFound: boolean | null;
  readonly flushSteps: number;
  readonly telemetry: CaptureTelemetrySnapshot;
}

export interface CaptureWindowController {
  readonly ready: boolean;
  setViewport(width: number, height: number): void;
  applyScenario(spec: CaptureScenarioInput): Promise<CaptureApplyResult>;
  stepStripFrame(ticks: number, steer?: number, brake?: boolean): Promise<CaptureApplyResult>;
  getTelemetry(): CaptureTelemetrySnapshot;
}

function hasCaptureQueryParam(search: string): boolean {
  if (!search) return false;
  const query = search.startsWith('?') ? search.slice(1) : search;
  return new URLSearchParams(query).get('capture') === '1';
}

function waitForMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      resolve();
    }
  });
}

async function waitForFontsAndImages(timeoutMs = 2500): Promise<void> {
  if (typeof document === 'undefined') return;
  const tasks: Promise<unknown>[] = [];
  const docFonts = (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts;
  if (docFonts?.ready) {
    tasks.push(docFonts.ready.catch(() => undefined));
  }
  const imgs = Array.from(document.querySelectorAll('img'));
  for (let i = 0; i < imgs.length; i++) {
    const img = imgs[i]!;
    if (!img.getAttribute('src')) continue;
    if (!img.complete) {
      tasks.push(
        new Promise<void>((resolve) => {
          const done = (): void => resolve();
          img.addEventListener('load', done, { once: true });
          img.addEventListener('error', done, { once: true });
        }),
      );
    } else if (typeof img.decode === 'function') {
      tasks.push(img.decode().catch(() => undefined));
    }
  }
  if (tasks.length > 0) {
    await Promise.race([Promise.all(tasks), waitForMs(timeoutMs)]);
  }
}

export async function bootPhysicsRuntime(): Promise<JoltRuntime> {
  const jolt = (await initJolt({
    locateFile: () => joltWasmUrl,
  })) as unknown as JoltModule;
  return new JoltRuntime(jolt);
}

/**
 * Composition root wiring core plumbing, headless simulation, Jolt WASM physics runtime,
 * Three.js renderer, and responsive cartoon HUD via strict dependency injection (zero singletons).
 */
export function mountSkiGame(
  viewportEl: HTMLElement,
  hudRootEl: HTMLElement,
  physicsRuntime?: JoltRuntime,
): SkiGameAppHandle {
  const isDevBuild = Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
  const windowSearch = typeof window !== 'undefined' ? window.location.search : '';
  const captureEnabled = isDevBuild || hasCaptureQueryParam(windowSearch);
  let devModeEnabled = resolveDevModeEnabled(
    isDevBuild,
    windowSearch,
    readSavedDevModePref(),
  );

  const eventBus = new EventBus<SimEventMap>();
  const profiler = new Profiler();
  const input = new InputManager({
    dragSensitivity: 1.0,
    maxSwipeConeRad: PUSH_OFF_TUNING.maxLaunchAngleRad,
    nowMs: () => performance.now(),
  });
  const wakeLock = new ScreenWakeLock({
    navigator: typeof navigator !== 'undefined' ? navigator : null,
    document: typeof document !== 'undefined' ? document : null,
  });
  const sim = new SkiSimulation({
    seed: 1337,
    skierId: DEFAULT_SKIER_ID,
    startStageId: DEFAULT_ENTRY_STAGE_ID,
    gameMode: 'campaign',
    campaignLevel: 1,
    progressiveDifficulty: false,
    eventBus,
    debugDrawEnabled: false,
    blizzardEnabled: false,
    physicsRuntime,
  });
  const renderer = new ThreeRenderer(viewportEl, eventBus, profiler);
  const audio = new AudioEngine(eventBus, {
    initialMuted: readSavedAudioMutedPref(),
    sampleManifest: DEFAULT_SAMPLE_MANIFEST,
    handbellSamples: DEFAULT_HANDBELL_SAMPLES,
    pickupSamples: DEFAULT_PICKUP_SAMPLES,
    deliveryPaperSamples: DEFAULT_DELIVERY_PAPER_SAMPLES,
    soloCheerSamples: DEFAULT_SOLO_CHEER_SAMPLES,
  });

  const capabilities = detectDeviceInputCapabilities();
  let captureModeActive = false;
  let gestureUnlockBound = false;

  const removeGestureUnlockListeners = (): void => {
    if (!gestureUnlockBound || typeof window === 'undefined') return;
    gestureUnlockBound = false;
    window.removeEventListener('pointerdown', handleFirstGestureUnlock);
    window.removeEventListener('touchend', handleFirstGestureUnlock);
    window.removeEventListener('keydown', handleFirstGestureUnlock);
  };

  const unlockAudioFromGesture = (): void => {
    if (captureModeActive) return;
    if (audio.needsGestureUnlock()) {
      audio.unlock();
    }
  };

  const handleFirstGestureUnlock = (): void => {
    unlockAudioFromGesture();
  };

  if (typeof window !== 'undefined') {
    gestureUnlockBound = true;
    window.addEventListener('pointerdown', handleFirstGestureUnlock, { passive: true });
    window.addEventListener('touchend', handleFirstGestureUnlock, { passive: true });
    window.addEventListener('keydown', handleFirstGestureUnlock, { passive: true });
  }
  let currentSeed = 1337;
  let overlayMode: OverlayMode = 'cover';
  let highestUnlockedChapter = readHighestUnlockedChapter();
  let selectedChapter = 1;
  let savedSteeringPref: SavedSteeringPref = readSavedSteeringPref();
  let autoTiltAttempted = false;
  let tiltActivatedAutomatically = false;
  let telemetryVisible = false;
  let lastObservedWorldGeneration = sim.getState().worldGeneration;
  let lastRawDtSec = FIXED_DT;
  let lastInputSource: 'none' | 'keyboard' | 'touch' = 'none';
  let leakCheckAccumSec = 0;
  let telemetrySampleAccumSec = TELEMETRY_SAMPLE_INTERVAL_SEC;

  const inputFrame: MutableInputFrameState = createInputFrameState();
  const intent: MutablePlayerIntent = createMutablePlayerIntent();
  const renderStats: MutableRenderTelemetryStats = createRenderTelemetryStats();
  const leakStatus: MutableLeakCheckStatus = createLeakCheckStatus();
  const profilerSnapshot: ProfilerSnapshot = {
    frameMs: 0,
    simMs: 0,
    renderMs: 0,
    streamMs: 0,
    avgFrameMs: 0,
    avgSimMs: 0,
    avgRenderMs: 0,
    maxFrameMs: 0,
    maxSimMs: 0,
    fps: 0,
    simSteps: 0,
  };

  const clearIntent = (): void => {
    intent.steer = 0;
    intent.pointerSteerDelta = 0;
    intent.brake = false;
    intent.brakeAmount = undefined;
    intent.pushOff = false;
    intent.pushOffDir = 0;
    intent.pushOffPower = 0.5;
  };

  const refreshRenderStats = (): void => {
    const stats = renderer.getStats();
    const g = stats.graphics;
    renderStats.drawCalls = stats.drawCalls;
    renderStats.triangles = stats.triangles;
    renderStats.geometries = stats.geometries;
    renderStats.textures = stats.textures;
    renderStats.activeChunks = stats.activeChunks;
    renderStats.queuedChunks = stats.queuedChunks;
    renderStats.activeObjects = g.activeObjects;
    renderStats.cachedObjects = g.cachedObjects;
    renderStats.activeResources = g.activeGeometries + g.activeMaterials + g.activeTextures;
    renderStats.cachedResources = g.cachedGeometries + g.cachedMaterials + g.cachedTextures;
    renderStats.contextLost = stats.contextLost;
  };

  const runAndStoreLeakCheck = (): void => {
    const report = renderer.runLeakCheck(20, true);
    leakStatus.hasRun = true;
    leakStatus.checkedAtSec = performance.now() * 0.001;
    leakStatus.totalLeaks = report.totalLeaks;
    leakStatus.detachedObjects = report.detachedObjects.length;
    leakStatus.uncollectedResources = report.uncollectedResources.length;
    leakStatus.untrackedSceneObjects = report.untrackedSceneObjects.length;
    leakStatus.persistingAcrossSnapshots = report.persistingAcrossSnapshots;
  };

  let loop!: FixedLoop;

  const syncPostResetPresentation = (): void => {
    const state = sim.getState();
    lastObservedWorldGeneration = state.worldGeneration;
    renderer.resetForNewRun(state);
    ui.resetRunState();
    if (!captureModeActive) {
      audio.resetRunState(state.worldGeneration);
    }
    profiler.resetPeaks();
  };

  type RunPlaybackTarget = 'play' | 'cover' | 'start' | 'paused' | 'gameover' | 'preserveStartOrPlay';

  const setPlaybackState = (
    target: 'play' | 'cover' | 'start' | 'paused' | 'gameover',
    options?: { resetSteerHint?: boolean; fullInputReset?: boolean },
  ): void => {
    clearIntent();
    if (options?.fullInputReset) {
      input.resetAll();
    } else {
      input.resetHeldInputs();
    }
    if (options?.resetSteerHint) {
      input.resetHasSteered();
    }
    if (target === 'play') {
      overlayMode = 'playing';
      sim.setPaused(false);
      loop.resetAccumulator();
      loop.resume();
      wakeLock.acquire();
    } else {
      overlayMode = target;
      sim.setPaused(true);
      loop.pause();
      wakeLock.release();
    }
  };

  const transitionRun = (
    mutateSim: () => boolean | void,
    target: RunPlaybackTarget = 'play',
    options?: { resetSteerHint?: boolean },
  ): void => {
    const shouldSync = mutateSim() !== false;
    if (shouldSync) {
      syncPostResetPresentation();
    }
    const resolvedTarget =
      target === 'preserveStartOrPlay'
        ? overlayMode === 'start' || overlayMode === 'cover'
          ? overlayMode
          : 'play'
        : target;
    if (resolvedTarget === 'start' || resolvedTarget === 'cover') {
      loop.resetAccumulator();
    }
    setPlaybackState(resolvedTarget, {
      fullInputReset: true,
      resetSteerHint: options?.resetSteerHint ?? true,
    });
  };

  const playUiCue = (kind: UiSoundKind = 'click'): void => {
    if (captureModeActive) return;
    unlockAudioFromGesture();
    audio.playUiSound(kind);
  };

  const toggleMute = (): void => {
    if (captureModeActive) return;
    unlockAudioFromGesture();
    const nextMuted = !audio.isMuted();
    audio.setMuted(nextMuted);
    writeSavedAudioMutedPref(nextMuted);
    if (!nextMuted) {
      audio.playUiSound('click');
    }
  };

  const openBook = (source: BookOpenSource = 'pointer'): void => {
    if (overlayMode !== 'cover') return;
    playUiCue('click');
    overlayMode = 'start'; // Open book immediately (behind any iOS permission dialog)

    if (autoTiltAttempted || input.tiltEnabled) return;
    autoTiltAttempted = true;

    const targetMode = resolveAutoSteeringMode({
      savedPref: savedSteeringPref,
      capabilities,
      tiltStatus: input.tiltStatus,
      openSource: source,
    });
    if (targetMode !== 'tilt') return;

    tiltActivatedAutomatically = true;
    // Called synchronously inside the user tap gesture so iOS requestPermission() succeeds
    void input.enableTilt().then((status) => {
      if (!tiltActivatedAutomatically) return;
      if (status === 'denied') {
        tiltActivatedAutomatically = false;
        savedSteeringPref = 'standard';
        writeSavedSteeringPref('standard');
        input.disableTilt(); // Resets status from 'denied' to 'inactive' so no error badge/toast appears
      } else if (status === 'insecure' || status === 'unsupported') {
        tiltActivatedAutomatically = false;
        input.disableTilt();
      }
    });
  };

  const closeBook = (): void => {
    if (overlayMode !== 'start') return;
    playUiCue('click');
    overlayMode = 'cover';
  };

  const selectChapter = (levelNumber: number): void => {
    if (isChapterUnlocked(levelNumber, highestUnlockedChapter, devModeEnabled)) {
      selectedChapter = levelNumber;
    }
  };

  const startRun = (chapterNumber?: number): void => {
    const requested =
      typeof chapterNumber === 'number' && Number.isFinite(chapterNumber)
        ? Math.floor(chapterNumber)
        : selectedChapter;
    const targetLevel = isChapterUnlocked(requested, highestUnlockedChapter, devModeEnabled)
      ? requested
      : 1;
    selectedChapter = targetLevel;
    transitionRun(() => {
      const st = sim.getState();
      if (
        !st.campaign.active ||
        st.campaign.levelNumber !== targetLevel ||
        st.tickCount > 0 ||
        st.timeRemainingSec !== st.maxTimeSec
      ) {
        sim.startCampaignLevel(targetLevel, 'start');
        return true;
      }
      return false;
    }, 'play');
  };

  const startEndlessRun = (): void => {
    transitionRun(() => {
      currentSeed += 1;
      sim.startEndlessMode(currentSeed);
    }, 'play');
  };

  const retryCampaignLevel = (): void => {
    if (!sim.getState().campaign.active) return;
    transitionRun(() => {
      sim.retryCurrentLevel();
    }, 'play');
  };

  const pauseRun = (): void => {
    if (overlayMode !== 'playing') return;
    setPlaybackState('paused');
  };

  const resumeRun = (): void => {
    if (overlayMode !== 'paused') return;
    setPlaybackState('play', { fullInputReset: true });
  };

  const restartRun = (): void => {
    transitionRun(() => {
      currentSeed += 1;
      if (sim.getState().gameMode === 'campaign') {
        sim.reset(currentSeed, sim.getState().skierId, {
          gameMode: 'campaign',
          campaignLevel: 1,
          forkMode: devModeEnabled ? sim.getForkMode() : 'normal',
        });
      } else {
        sim.startEndlessMode(currentSeed);
      }
    }, 'play');
  };

  const returnToMenu = (): void => {
    const targetLevel = isChapterUnlocked(selectedChapter, highestUnlockedChapter, devModeEnabled)
      ? selectedChapter
      : 1;
    transitionRun(() => {
      sim.reset(currentSeed, sim.getState().skierId, {
        gameMode: 'campaign',
        campaignLevel: targetLevel,
        forkMode: devModeEnabled ? sim.getForkMode() : 'normal',
      });
    }, 'start');
  };

  const applyStageWalkthroughReset = (stageId: string, forkMode: TrailForkMode): void => {
    transitionRun(() => {
      sim.reset(currentSeed, sim.getState().skierId, {
        startStageId: stageId,
        gameMode: 'endless',
        forkMode,
        progressiveDifficulty: forkMode === 'normal',
      });
    }, 'preserveStartOrPlay');
  };

  const togglePause = (): void => {
    if (overlayMode === 'playing') {
      playUiCue('click');
      pauseRun();
    } else if (overlayMode === 'paused') {
      playUiCue('click');
      if (ui.dismissSubpageIfOpen()) return;
      resumeRun();
    }
  };

  const toggleBlizzard = (): void => {
    const next = !sim.getState().activeWeather.blizzardEnabled;
    sim.setBlizzardEnabled(next);
  };

  const toggleDebugDraw = (): void => {
    sim.setDebugDrawEnabled(!sim.getState().debugDraw.enabled);
  };

  const toggleTelemetry = (): void => {
    telemetryVisible = !telemetryVisible;
    if (telemetryVisible) {
      refreshRenderStats();
      if (!leakStatus.hasRun) {
        runAndStoreLeakCheck();
      }
      telemetrySampleAccumSec = 0;
    }
  };

  const setTiltEnabled = (enabled: boolean): void => {
    autoTiltAttempted = true;
    tiltActivatedAutomatically = false;
    if (enabled) {
      // Invoke enableTilt() synchronously inside the UI click handler for iOS gesture activation
      void input.enableTilt().then((status) => {
        if (status === 'waiting' || status === 'active') {
          savedSteeringPref = 'tilt';
          writeSavedSteeringPref('tilt');
        } else if (status === 'denied' || status === 'insecure' || status === 'unsupported') {
          savedSteeringPref = 'standard';
          writeSavedSteeringPref('standard');
        }
      });
    } else {
      input.disableTilt();
      savedSteeringPref = 'standard';
      writeSavedSteeringPref('standard');
    }
  };

  let devPanel: DevPanel | null = null;

  const unsubGoalReached = eventBus.on('GOAL_REACHED', (ev) => {
    if (!devModeEnabled) {
      const nextUnlocked = computeNextUnlockedChapter(highestUnlockedChapter, ev.levelNumber);
      if (nextUnlocked > highestUnlockedChapter) {
        highestUnlockedChapter = writeHighestUnlockedChapter(nextUnlocked);
      }
    }
    const nextLevel = Math.min(CAMPAIGN_LEVEL_COUNT, ev.levelNumber + 1);
    if (isChapterUnlocked(nextLevel, highestUnlockedChapter, devModeEnabled)) {
      selectedChapter = nextLevel;
    }
  });

  const uiCallbacks: GameUICallbacks = {
    onOpenBook: openBook,
    onCloseBook: closeBook,
    onSelectChapter: selectChapter,
    onStart: (chapterNumber?: number) => {
      playUiCue('click');
      startRun(chapterNumber);
    },
    onStartEndless: () => {
      playUiCue('click');
      startEndlessRun();
    },
    onResume: () => {
      playUiCue('click');
      resumeRun();
    },
    onRestart: () => {
      playUiCue('click');
      restartRun();
    },
    onRetryLevel: () => {
      playUiCue('click');
      retryCampaignLevel();
    },
    onReturnToMenu: () => {
      playUiCue('click');
      returnToMenu();
    },
    onSelectSkier: (skierId: string) => {
      sim.setSkier(skierId);
    },
    onTogglePause: togglePause,
    onToggleMute: toggleMute,
    onUiSound: playUiCue,
    onToggleBlizzard: toggleBlizzard,
    onToggleDebugDraw: toggleDebugDraw,
    onToggleTelemetry: toggleTelemetry,
    onSetTiltEnabled: setTiltEnabled,
    onScrubClockRatio: (ratio: number) => {
      sim.setClockElapsedRatio(ratio);
    },
    onToggleDevMode: () => {
      setDevModeEnabled(!devModeEnabled, true);
    },
  };

  const ui = new GameUI(hudRootEl, eventBus, uiCallbacks, capabilities);

  const resetAllSavedState = (): void => {
    clearAllSavedState();
    clearSavedAudioMutedPref();
    audio.setMuted(false);
    highestUnlockedChapter = 1;
    selectedChapter = 1;
    savedSteeringPref = 'auto';
    autoTiltAttempted = false;
    tiltActivatedAutomatically = false;
    input.disableTilt();
    lastObservedTiltStatus = input.tiltStatus;
    if (loop.timeScale !== 1) {
      loop.setTimeScale(1);
    }
    if (!sim.getAutoTimerEnabled()) {
      sim.setAutoTimerEnabled(true);
    }
    transitionRun(() => {
      sim.reset(currentSeed, DEFAULT_SKIER_ID, {
        startStageId: DEFAULT_ENTRY_STAGE_ID,
        gameMode: 'campaign',
        campaignLevel: 1,
        forkMode: 'normal',
      });
    }, 'cover');
    const nextDevMode = resolveDevModeEnabled(
      isDevBuild,
      typeof window !== 'undefined' ? window.location.search : '',
      null,
    );
    if (nextDevMode !== devModeEnabled) {
      setDevModeEnabled(nextDevMode, false);
    } else {
      devPanel?.setOpen(false);
    }
    ui.showToast('Saved state reset');
  };

  const syncDevPanel = (enabled: boolean): void => {
    if (enabled) {
      if (!devPanel) {
        devPanel = new DevPanel(
          hudRootEl,
          {
            onSelectCampaignLevel: (levelNumber: number) => {
              selectedChapter = levelNumber;
              transitionRun(() => {
                sim.startCampaignLevel(levelNumber, 'qa');
              }, 'preserveStartOrPlay');
            },
            onJumpToGoal: () => {
              if (!sim.getState().campaign.active) {
                sim.startCampaignLevel(sim.getCurrentCampaignLevel(), 'qa');
              }
              if (sim.jumpToGoalStageForQA()) {
                transitionRun(() => true, 'play', { resetSteerHint: false });
              }
            },
            onSelectStage: (stageId: string) => {
              applyStageWalkthroughReset(stageId, sim.getForkMode());
            },
            onSelectStageFlow: (flow: TrailForkMode) => {
              sim.setAutoTimerEnabled(flow === 'normal');
              applyStageWalkthroughReset(sim.getStartStageId(), flow);
            },
            onSetAutoTimerEnabled: (autoEnabled: boolean) => {
              sim.setAutoTimerEnabled(autoEnabled);
            },
            onSetTimeScale: (scale: number) => {
              loop.setTimeScale(scale);
            },
            onStepSingleTick: () => {
              if (overlayMode === 'playing' && !sim.getState().paused) {
                loop.requestStep(1);
              }
            },
            onSelectPickupSound: (preset: PickupSoundPreset) => {
              unlockAudioFromGesture();
              audio.setPickupSoundPreset(preset);
              audio.previewPresentPickup(false);
            },
            onPreviewPickupSound: (isGlowing: boolean) => {
              unlockAudioFromGesture();
              audio.previewPresentPickup(isGlowing);
            },
            onPreviewDeliverySound: (countDelivered: number, childCount?: number) => {
              unlockAudioFromGesture();
              audio.previewPresentDelivery(countDelivered, childCount);
            },
            onResetSavedState: resetAllSavedState,
            onDisableDevMode: () => {
              setDevModeEnabled(false, true);
            },
          },
          typeof window !== 'undefined' ? window : null,
        );
      }
      ui.setClockScrubEnabled(true);
      return;
    }

    devPanel?.dispose();
    devPanel = null;
    ui.setClockScrubEnabled(false);

    if (loop.timeScale !== 1) {
      loop.setTimeScale(1);
    }
    if (!sim.getAutoTimerEnabled()) {
      sim.setAutoTimerEnabled(true);
    }
    if (!devModeEnabled && selectedChapter > highestUnlockedChapter) {
      selectedChapter = highestUnlockedChapter;
    }
    if (
      (overlayMode === 'start' || overlayMode === 'cover') &&
      (sim.getForkMode() !== 'normal' || sim.getStartStageId() !== DEFAULT_ENTRY_STAGE_ID)
    ) {
      returnToMenu();
    }
  };

  const setDevModeEnabled = (enabled: boolean, persist: boolean): void => {
    const changed = enabled !== devModeEnabled;
    devModeEnabled = enabled;
    if (persist) {
      writeSavedDevModePref(enabled);
    }
    syncDevPanel(enabled);
    if (changed && persist) {
      ui.showToast(enabled ? 'QA mode enabled' : 'QA mode disabled');
    }
  };

  // Pre-allocated UI update payloads (zero per-frame heap allocations)
  const uiUpdateData = {
    simState: sim.getState(),
    profiler: profilerSnapshot,
    renderStats,
    leakStatus,
    hasSteered: false,
    debugDrawEnabled: false,
    telemetryVisible: false,
    muted: audio.isMuted(),
    tiltEnabled: false,
    tiltStatus: input.tiltStatus,
    lastInputSource: 'none' as 'none' | 'keyboard' | 'touch',
    overlayMode: 'cover' as OverlayMode,
    selectedChapter: 1,
    highestUnlockedChapter: 1,
    allChaptersUnlocked: false,
    projectWorldToScreen: renderer.projectWorldToScreen,
  };
  const devPanelUpdateData = {
    simState: sim.getState(),
    overlayMode: 'cover' as OverlayMode,
    selectedStageId: sim.getStartStageId(),
    stageFlow: sim.getForkMode(),
    autoTimerEnabled: sim.getAutoTimerEnabled(),
    timeScale: 1,
    campaignLevel: sim.getCurrentCampaignLevel(),
    pickupSoundPreset: audio.getPickupSoundPreset(),
  };

  let lastObservedTiltStatus = input.tiltStatus;

  loop = new FixedLoop({
    fixedDt: FIXED_DT,
    profiler,
    onBeforeFrame: (rawDtSec: number) => {
      lastRawDtSec = rawDtSec;
      const simStateBeforeInput = sim.getState();
      const isActivelyPlaying = overlayMode === 'playing' && !simStateBeforeInput.paused;
      input.sampleFrameInto(inputFrame, isActivelyPlaying);
      if (inputFrame.lastInputSource !== 'none') {
        lastInputSource = inputFrame.lastInputSource;
      }

      const curTiltStatus = input.tiltStatus;
      if (curTiltStatus !== lastObservedTiltStatus) {
        if (curTiltStatus === 'no-sensor') {
          if (tiltActivatedAutomatically) {
            tiltActivatedAutomatically = false;
            input.disableTilt(); // Silent fallback to Standard without warning badge/toast
          } else {
            savedSteeringPref = 'standard';
            writeSavedSteeringPref('standard');
          }
        }
        lastObservedTiltStatus = input.tiltStatus;
      }

      // If auto-tilt was chosen (e.g. iPad with keyboard-only Bluetooth pairing) and the user
      // steers/pushes off with a physical keyboard key, silently drop auto-tilt back to Standard.
      if (
        savedSteeringPref === 'auto' &&
        tiltActivatedAutomatically &&
        input.tiltEnabled &&
        inputFrame.lastInputSource === 'keyboard'
      ) {
        tiltActivatedAutomatically = false;
        input.disableTilt();
        lastObservedTiltStatus = input.tiltStatus;
      }

      // Process mode/debug/pause toggles regardless of pause state
      if (inputFrame.toggleBlizzardPressed) {
        toggleBlizzard();
      }
      if (inputFrame.toggleDebugPressed) {
        toggleDebugDraw();
      }
      if (inputFrame.toggleProfilerPressed) {
        toggleTelemetry();
      }
      if (inputFrame.togglePausePressed) {
        togglePause();
      }
      if (inputFrame.toggleMutePressed) {
        toggleMute();
      }

      const simState = sim.getState();
      if (simState.gameOver && overlayMode === 'playing') {
        setPlaybackState('gameover');
      }

      if (overlayMode !== 'playing' || simState.paused) {
        clearIntent();
        return;
      }

      // Accumulate drag delta & edge-triggered push-off so 120/144 Hz zero-step frames never drop input
      intent.steer = inputFrame.steer;
      intent.brake = inputFrame.brakeHeld;
      intent.brakeAmount = inputFrame.brakeAmount;
      intent.pointerSteerDelta += inputFrame.dragDelta * POINTER_DRAG_STEER_SCALE;
      if (inputFrame.pushOffPressed) {
        intent.pushOff = true;
        intent.pushOffDir = inputFrame.pushOffDir;
        intent.pushOffPower = inputFrame.pushOffPower;
      }
    },
    onCapturePreviousPose: () => {
      sim.savePreviousPoses();
    },
    onFixedStep: (dt: number) => {
      const prevGen = sim.getState().worldGeneration;
      sim.step(dt, intent);
      const nextGen = sim.getState().worldGeneration;
      if (nextGen !== prevGen || nextGen !== lastObservedWorldGeneration) {
        lastObservedWorldGeneration = nextGen;
        clearIntent();
      } else {
        // Consume single-frame drag delta & edge-triggered push-off immediately after the first substep
        intent.pointerSteerDelta = 0;
        intent.pushOff = false;
        intent.pushOffDir = 0;
        intent.pushOffPower = 0.5;
      }
    },
    onRender: (alpha: number, frameDtSec: number) => {
      const simState = sim.getState();
      renderer.sync(simState, alpha, frameDtSec);
      audio.sync(simState, overlayMode, frameDtSec);

      if (isDevBuild || telemetryVisible) {
        leakCheckAccumSec += lastRawDtSec;
        if (leakCheckAccumSec >= LEAK_CHECK_INTERVAL_SEC) {
          leakCheckAccumSec = 0;
          runAndStoreLeakCheck();
        }
      }

      if (telemetryVisible) {
        telemetrySampleAccumSec += lastRawDtSec;
        if (telemetrySampleAccumSec >= TELEMETRY_SAMPLE_INTERVAL_SEC) {
          telemetrySampleAccumSec = 0;
          refreshRenderStats();
        }
      }

      profiler.getSnapshot(profilerSnapshot);
      uiUpdateData.simState = simState;
      uiUpdateData.hasSteered = input.hasSteered;
      uiUpdateData.debugDrawEnabled = simState.debugDraw.enabled;
      uiUpdateData.telemetryVisible = telemetryVisible;
      uiUpdateData.muted = audio.isMuted();
      uiUpdateData.tiltEnabled = input.tiltEnabled;
      uiUpdateData.tiltStatus = input.tiltStatus;
      uiUpdateData.lastInputSource = lastInputSource;
      uiUpdateData.overlayMode = overlayMode;
      uiUpdateData.selectedChapter = selectedChapter;
      uiUpdateData.highestUnlockedChapter = highestUnlockedChapter;
      uiUpdateData.allChaptersUnlocked = devModeEnabled;
      ui.update(uiUpdateData, frameDtSec);
      if (devPanel) {
        devPanelUpdateData.simState = simState;
        devPanelUpdateData.overlayMode = overlayMode;
        devPanelUpdateData.selectedStageId = sim.getStartStageId();
        devPanelUpdateData.stageFlow = sim.getForkMode();
        devPanelUpdateData.autoTimerEnabled = sim.getAutoTimerEnabled();
        devPanelUpdateData.timeScale = loop.timeScale;
        devPanelUpdateData.campaignLevel = sim.getCurrentCampaignLevel();
        devPanelUpdateData.pickupSoundPreset = audio.getPickupSoundPreset();
        devPanel.update(devPanelUpdateData);
      }
    },
  });

  // Start paused on the Start / Skier Select card while streaming the 3D scene behind it
  sim.setPaused(true);
  loop.pause();
  syncDevPanel(devModeEnabled);

  input.attach(window, viewportEl);
  if (
    savedSteeringPref === 'tilt' &&
    !input.tiltRequiresPermission &&
    input.tiltStatus === 'inactive'
  ) {
    autoTiltAttempted = true;
    void input.enableTilt();
  }

  const handleResize = (): void => {
    const w = viewportEl.clientWidth || window.innerWidth;
    const h = viewportEl.clientHeight || window.innerHeight;
    renderer.resize(w, h);
  };

  const handleBlur = (): void => {
    input.resetHeldInputs();
    clearIntent();
    if (overlayMode === 'playing') {
      pauseRun();
    }
  };

  const handleVisibilityChange = (): void => {
    if (document.hidden) {
      audio.setSuspended(true);
      input.resetHeldInputs();
      clearIntent();
      wakeLock.release();
      if (overlayMode === 'playing') {
        pauseRun();
      }
    } else if (!captureModeActive) {
      audio.setSuspended(false);
    }
  };

  const handleFocus = (): void => {
    if (!document.hidden && !captureModeActive) {
      audio.setSuspended(false);
    }
  };

  window.addEventListener('resize', handleResize);
  window.addEventListener('blur', handleBlur);
  window.addEventListener('focus', handleFocus);
  document.addEventListener('visibilitychange', handleVisibilityChange);

  handleResize();
  loop.start();

  // Dev-only / `?capture=1` deterministic visual frame-capture harness
  let captureExposed = false;
  if (captureEnabled && typeof window !== 'undefined') {
    const captureStepIntent: MutablePlayerIntent = createMutablePlayerIntent();
    let activeCameraOverride: CaptureCameraSpec | null = null;

    const resetCaptureStepIntent = (): void => {
      captureStepIntent.steer = 0;
      captureStepIntent.pointerSteerDelta = 0;
      captureStepIntent.brake = false;
      captureStepIntent.brakeAmount = undefined;
      captureStepIntent.pushOff = false;
      captureStepIntent.pushOffDir = 0;
      captureStepIntent.pushOffPower = 0.75;
    };

    const applyActiveCameraOverride = (): void => {
      if (!activeCameraOverride) {
        renderer.clearCameraOverride();
        return;
      }
      if (activeCameraOverride.mode === 'world') {
        renderer.setCameraOverride(
          activeCameraOverride.offsetX,
          activeCameraOverride.offsetY,
          activeCameraOverride.offsetZ,
          activeCameraOverride.lookAtOffsetX,
          activeCameraOverride.lookAtOffsetY,
          activeCameraOverride.lookAtOffsetZ,
          activeCameraOverride.fovDeg,
        );
        return;
      }
      const sk = sim.getState().currSkier;
      const cosH = Math.cos(sk.headingRad);
      const sinH = Math.sin(sk.headingRad);
      const posX = sk.posX + activeCameraOverride.offsetX * cosH + activeCameraOverride.offsetZ * sinH;
      const posY = sk.posY + activeCameraOverride.offsetY;
      const posZ = sk.posZ - activeCameraOverride.offsetX * sinH + activeCameraOverride.offsetZ * cosH;
      const lookAtX =
        sk.posX +
        activeCameraOverride.lookAtOffsetX * cosH +
        activeCameraOverride.lookAtOffsetZ * sinH;
      const lookAtY = sk.posY + activeCameraOverride.lookAtOffsetY;
      const lookAtZ =
        sk.posZ -
        activeCameraOverride.lookAtOffsetX * sinH +
        activeCameraOverride.lookAtOffsetZ * cosH;
      renderer.setCameraOverride(
        posX,
        posY,
        posZ,
        lookAtX,
        lookAtY,
        lookAtZ,
        activeCameraOverride.fovDeg,
      );
    };

    const syncUiForCapture = (frameDtSec: number): void => {
      const simState = sim.getState();
      if (telemetryVisible) {
        refreshRenderStats();
        if (!leakStatus.hasRun) {
          runAndStoreLeakCheck();
        }
      }
      profiler.getSnapshot(profilerSnapshot);
      uiUpdateData.simState = simState;
      uiUpdateData.hasSteered = input.hasSteered;
      uiUpdateData.debugDrawEnabled = simState.debugDraw.enabled;
      uiUpdateData.telemetryVisible = telemetryVisible;
      uiUpdateData.muted = audio.isMuted();
      uiUpdateData.tiltEnabled = input.tiltEnabled;
      uiUpdateData.tiltStatus = input.tiltStatus;
      uiUpdateData.lastInputSource = lastInputSource;
      uiUpdateData.overlayMode = overlayMode;
      uiUpdateData.selectedChapter = selectedChapter;
      uiUpdateData.highestUnlockedChapter = highestUnlockedChapter;
      uiUpdateData.allChaptersUnlocked = devModeEnabled;
      ui.update(uiUpdateData, frameDtSec);
      if (devPanel) {
        devPanelUpdateData.simState = simState;
        devPanelUpdateData.overlayMode = overlayMode;
        devPanelUpdateData.selectedStageId = sim.getStartStageId();
        devPanelUpdateData.stageFlow = sim.getForkMode();
        devPanelUpdateData.autoTimerEnabled = sim.getAutoTimerEnabled();
        devPanelUpdateData.timeScale = loop.timeScale;
        devPanelUpdateData.campaignLevel = sim.getCurrentCampaignLevel();
        devPanelUpdateData.pickupSoundPreset = audio.getPickupSoundPreset();
        devPanel.update(devPanelUpdateData);
      }
    };

    const readCaptureTelemetry = (): CaptureTelemetrySnapshot => {
      const s = sim.getState();
      const stats = renderer.getStats();
      return {
        tickCount: s.tickCount,
        activeStageId: s.activeStageId,
        skierId: s.skierId,
        skierState: s.skierState,
        posX: s.currSkier.posX,
        posY: s.currSkier.posY,
        posZ: s.currSkier.posZ,
        speed: s.currSkier.speed,
        grounded: s.currSkier.grounded,
        sunsetProgress: s.sunsetProgress,
        blizzardEnabled: s.activeWeather.blizzardEnabled,
        carriedCount: s.carriedCount,
        overlayMode,
        drawCalls: stats.drawCalls,
        triangles: stats.triangles,
        activeChunks: stats.activeChunks,
        queuedChunks: stats.queuedChunks,
        assetReady: renderer.isAssetReady(),
      };
    };

    const captureController: CaptureWindowController = {
      ready: true,
      setViewport(width: number, height: number): void {
        renderer.resize(width, height);
      },
      async applyScenario(spec: CaptureScenarioInput): Promise<CaptureApplyResult> {
        captureModeActive = true;
        removeGestureUnlockListeners();
        // Freeze wall-clock rAF stepping so every tick & render is 100% deterministic
        loop.stop();
        loop.setTimeScale(0);
        loop.pause();
        loop.resetAccumulator();
        input.resetAll();
        clearIntent();
        resetCaptureStepIntent();
        activeCameraOverride = spec.camera ?? null;
        renderer.clearCameraOverride();

        const wantDevPanel = Boolean(spec.devPanelOpen);
        setDevModeEnabled(wantDevPanel, false);
        if (wantDevPanel) {
          devPanel?.setOpen(true);
        }
        hudRootEl.style.display = spec.hideHud && !wantDevPanel ? 'none' : '';

        const seed = spec.seed ?? 1337;
        currentSeed = seed;
        const gameMode = spec.gameMode ?? 'campaign';
        const skierId = spec.skierId ?? DEFAULT_SKIER_ID;
        const startStageId = spec.startStageId ?? DEFAULT_ENTRY_STAGE_ID;
        const forkMode: TrailForkMode =
          spec.forkMode ?? (gameMode !== 'campaign' && spec.startStageId ? 'lock' : 'normal');
        const hasPushOff = Boolean(spec.warmupSteps?.some((step) => step.pushOff));

        if (gameMode === 'campaign') {
          const level = spec.campaignLevel ?? 1;
          selectedChapter = level;
          sim.reset(seed, skierId, {
            gameMode: 'campaign',
            campaignLevel: level,
            forkMode,
          });
        } else {
          sim.reset(seed, skierId, {
            gameMode,
            startStageId,
            forkMode,
            progressiveDifficulty: false,
            startStationary: true,
          });
        }
        syncPostResetPresentation();

        const applyAtmosphereAndFlags = (): void => {
          sim.setAutoTimerEnabled(false);
          sim.setBlizzardEnabled(Boolean(spec.blizzardEnabled));
          sim.syncWeatherImmediateForQA();
          if (spec.clockElapsedRatio !== undefined) {
            sim.setClockElapsedRatioForQA(spec.clockElapsedRatio);
          }
          sim.setDebugDrawEnabled(Boolean(spec.debugDraw));
          telemetryVisible = Boolean(spec.telemetryVisible);
        };
        applyAtmosphereAndFlags();

        let seekFound: boolean | null = null;
        if (spec.jumpToGoalStage) {
          if (!sim.getState().campaign.active) {
            sim.startCampaignLevel(spec.campaignLevel ?? 1, 'qa');
          }
          seekFound = sim.jumpToGoalStageForQA();
          syncPostResetPresentation();
          applyAtmosphereAndFlags();
        } else if (spec.seekFeature) {
          seekFound = sim.seekFeatureForQA(spec.seekFeature, spec.targetDistanceOffsetM, {
            stationary: !hasPushOff && !spec.strip,
          });
          syncPostResetPresentation();
          applyAtmosphereAndFlags();
        }

        if (spec.carriedPresentsCount !== undefined) {
          sim.setCarriedPresentsCountForQA(spec.carriedPresentsCount);
        }
        if (spec.goldenGlowSec !== undefined && spec.goldenGlowSec > 0) {
          sim.setGoldenGlowForQA(spec.goldenGlowSec);
        }
        if (spec.triggerWhiteoutPhase) {
          sim.setWhiteoutPhaseForQA(spec.triggerWhiteoutPhase);
        }

        // Snap atmosphere & initialize world-space snow before warmup motion starts
        applyActiveCameraOverride();
        renderer.snapAtmosphere();
        renderer.sync(sim.getState(), 1, 0, 50, false);

        const warmupSteps = spec.warmupSteps ?? [];
        let totalWarmupTicks = 0;
        for (let i = 0; i < warmupSteps.length; i++) {
          totalWarmupTicks += Math.max(0, Math.floor(warmupSteps[i]!.ticks));
        }

        if (totalWarmupTicks > 0) {
          sim.setPaused(false);
          let ticksRemaining = totalWarmupTicks;
          for (let i = 0; i < warmupSteps.length; i++) {
            const step = warmupSteps[i]!;
            const count = Math.max(0, Math.floor(step.ticks));
            for (let t = 0; t < count; t++) {
              captureStepIntent.steer = step.steer ?? 0;
              captureStepIntent.pointerSteerDelta = 0;
              captureStepIntent.brake = Boolean(step.brake);
              captureStepIntent.brakeAmount = step.brake ? 1.0 : undefined;
              captureStepIntent.pushOff = Boolean(step.pushOff && t === 0);
              captureStepIntent.pushOffDir = 0;
              captureStepIntent.pushOffPower = 0.75;

              sim.savePreviousPoses();
              sim.step(FIXED_DT, captureStepIntent);
              ticksRemaining--;
              if (ticksRemaining < 24) {
                applyActiveCameraOverride();
                renderer.sync(sim.getState(), 1, FIXED_DT, 1, false);
              }
            }
          }
        }

        // Post-warmup instant triggers (shockwave, stumble burst, wipeout ragdoll)
        if (spec.goldenGlowSec !== undefined && spec.goldenGlowSec > 0 && totalWarmupTicks > 0) {
          sim.setGoldenGlowForQA(spec.goldenGlowSec);
          applyActiveCameraOverride();
          for (let k = 0; k < 5; k++) {
            renderer.sync(sim.getState(), 1, FIXED_DT, 1, false);
          }
        }
        if (spec.triggerStumble) {
          sim.setPaused(false);
          sim.triggerStumbleForQA();
          resetCaptureStepIntent();
          for (let k = 0; k < 5; k++) {
            sim.savePreviousPoses();
            sim.step(FIXED_DT, captureStepIntent);
            applyActiveCameraOverride();
            renderer.sync(sim.getState(), 1, FIXED_DT, 1, false);
          }
        }
        if (spec.triggerWipeout) {
          sim.setPaused(false);
          sim.triggerWipeoutForQA();
          resetCaptureStepIntent();
          for (let k = 0; k < 12; k++) {
            sim.savePreviousPoses();
            sim.step(FIXED_DT, captureStepIntent);
            applyActiveCameraOverride();
            renderer.sync(sim.getState(), 1, FIXED_DT, 1, false);
          }
        }

        // Apply overlay mode & optional subpage (keep loop stopped so state stays frozen)
        const targetOverlay: OverlayMode = spec.overlayMode ?? 'playing';
        overlayMode = targetOverlay;
        sim.setPaused(targetOverlay !== 'playing');
        while (ui.dismissSubpageIfOpen()) {
          // Dismiss any open Help / Settings modal from prior scenario
        }
        ui.resetRunState();
        syncUiForCapture(0);

        if (spec.subpage === 'help') {
          const selector = targetOverlay === 'paused' ? '.sg-bookmark-help' : '.sg-help-btn';
          const btn = hudRootEl.querySelector(selector) as HTMLButtonElement | null;
          btn?.click();
          syncUiForCapture(0);
        } else if (spec.subpage === 'settings') {
          const btn = hudRootEl.querySelector('.sg-btn-settings') as HTMLButtonElement | null;
          btn?.click();
          syncUiForCapture(0);
        }

        applyActiveCameraOverride();
        await waitForFontsAndImages(2500);
        const flush = renderer.flushStreaming(sim.getState(), 140);
        syncUiForCapture(0);
        await nextAnimationFrame();

        return {
          ok: true,
          seekFound,
          flushSteps: flush.steps,
          telemetry: readCaptureTelemetry(),
        };
      },
      async stepStripFrame(
        ticks: number,
        steer = 0,
        brake = false,
      ): Promise<CaptureApplyResult> {
        const count = Math.max(0, Math.floor(Number.isFinite(ticks) ? ticks : 0));
        const wasPaused = sim.getState().paused;
        sim.setPaused(false);
        for (let t = 0; t < count; t++) {
          captureStepIntent.steer = steer;
          captureStepIntent.pointerSteerDelta = 0;
          captureStepIntent.brake = Boolean(brake);
          captureStepIntent.brakeAmount = brake ? 1.0 : undefined;
          captureStepIntent.pushOff = false;
          captureStepIntent.pushOffDir = 0;
          captureStepIntent.pushOffPower = 0.75;

          sim.savePreviousPoses();
          sim.step(FIXED_DT, captureStepIntent);
          applyActiveCameraOverride();
          renderer.sync(sim.getState(), 1, FIXED_DT, 4, false);
        }
        sim.setPaused(wasPaused);
        applyActiveCameraOverride();
        const flush = renderer.flushStreaming(sim.getState(), 40);
        syncUiForCapture(count * FIXED_DT);
        await nextAnimationFrame();

        return {
          ok: true,
          seekFound: null,
          flushSteps: flush.steps,
          telemetry: readCaptureTelemetry(),
        };
      },
      getTelemetry: readCaptureTelemetry,
    };

    (window as Window & { __SKIGAME_CAPTURE__?: CaptureWindowController }).__SKIGAME_CAPTURE__ =
      captureController;
    captureExposed = true;
  }

  let disposed = false;
  return {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (captureExposed && typeof window !== 'undefined') {
        delete (window as Window & { __SKIGAME_CAPTURE__?: CaptureWindowController })
          .__SKIGAME_CAPTURE__;
      }
      loop.stop();
      removeGestureUnlockListeners();
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      wakeLock.dispose();
      input.detach();
      devPanel?.dispose();
      devPanel = null;
      unsubGoalReached();
      ui.dispose();
      audio.dispose();
      renderer.dispose();
      sim.dispose();
      eventBus.clear();
    },
  };
}

function renderBootErrorCard(hudRootEl: HTMLElement): void {
  const card = document.createElement('div');
  card.setAttribute('role', 'alert');
  card.style.position = 'fixed';
  card.style.inset = '0';
  card.style.display = 'flex';
  card.style.alignItems = 'center';
  card.style.justifyContent = 'center';
  card.style.padding = '24px';
  card.style.pointerEvents = 'auto';
  card.style.fontFamily = 'system-ui, -apple-system, sans-serif';

  const box = document.createElement('div');
  box.style.maxWidth = '420px';
  box.style.padding = '20px 24px';
  box.style.borderRadius = '14px';
  box.style.background = '#f7eedb';
  box.style.color = '#3b2618';
  box.style.border = '2px solid #9b4a30';
  box.style.boxShadow = '0 12px 32px rgba(24, 32, 70, 0.25)';
  box.style.textAlign = 'center';

  const title = document.createElement('h2');
  title.textContent = 'Unable to Start Game';
  title.style.margin = '0 0 8px';
  title.style.fontSize = '20px';

  const msg = document.createElement('p');
  msg.textContent = 'The physics engine failed to load. Please reload the page to try again.';
  msg.style.margin = '0';
  msg.style.fontSize = '15px';
  msg.style.lineHeight = '1.45';

  box.append(title, msg);
  card.appendChild(box);
  hudRootEl.appendChild(card);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const viewportEl = document.getElementById('viewport');
  const hudRootEl = document.getElementById('hud-root');
  if (viewportEl && hudRootEl) {
    void bootPhysicsRuntime()
      .then((physicsRuntime) => {
        const app = mountSkiGame(viewportEl, hudRootEl, physicsRuntime);
        window.addEventListener(
          'pagehide',
          () => {
            app.dispose();
            physicsRuntime.dispose();
          },
          { once: true },
        );
      })
      .catch((err) => {
        console.error('Failed to initialize physics runtime:', err);
        renderBootErrorCard(hudRootEl);
      });
  }
}
