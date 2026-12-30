/// <reference types="vite/client" />
import initJolt from 'jolt-physics/wasm';
import joltWasmUrl from 'jolt-physics/jolt-physics.wasm.wasm?url';
import {
  AudioEngine,
  DEFAULT_DELIVERY_PAPER_SAMPLES,
  DEFAULT_FANFARE_SAMPLES,
  DEFAULT_GOLDEN_GLOW_SAMPLES,
  DEFAULT_HANDBELL_SAMPLES,
  DEFAULT_PICKUP_SAMPLES,
  DEFAULT_SAMPLE_MANIFEST,
  DEFAULT_SOLO_CHEER_SAMPLES,
  DEFAULT_TIMEOUT_SAMPLES,
  clearSavedAudioMutedPref,
  readSavedAudioMutedPref,
  writeSavedAudioMutedPref,
} from './audio';
import { installCaptureHarness } from './captureHarness';
import {
  CAMPAIGN_LEVEL_COUNT,
  evaluateChapterStars,
  getCampaignLevelDef,
  PUSH_OFF_TUNING,
} from './content/campaignLevels';
import { DEFAULT_SKIER_ID, getSkierDef } from './content/characters';
import { DEFAULT_ENTRY_STAGE_ID, getStageDef, GOAL_STAGE_ID } from './content/stages';
import { EventBus } from './core/eventBus';
import { FIXED_DT, FixedLoop } from './core/fixedLoop';
import {
  InputManager,
  createInputFrameState,
  type MutableInputFrameState,
} from './core/input';
import { Profiler, type ProfilerSnapshot } from './core/profiler';
import { ScreenWakeLock } from './core/screenWakeLock';
import { QaInspectCamera } from './qaInspectCamera';
import { ThreeRenderer } from './render/three';
import {
  createMutablePlayerIntent,
  DEFAULT_PACING_EXPERIMENT_MODE,
  type MutablePlayerIntent,
  type PacingExperimentMode,
  type RunCheckpoint,
  type SimEventMap,
} from './sim/contracts';
import { JoltRuntime, type JoltModule } from './sim/physics/joltRuntime';
import { SkiSimulation, type TrailForkMode } from './sim/skiSimulation';
import {
  AutoTiltController,
  DevPanel,
  GameUI,
  QA_LEVEL_ENTRY_STAGE_VALUE,
  RunCheckpointPersistenceController,
  clearAllSavedState,
  computeNextUnlockedChapter,
  createLeakCheckStatus,
  createRenderTelemetryStats,
  detectDeviceInputCapabilities,
  getQaFeaturePreset,
  isChapterUnlocked,
  isSavedCheckpointResumable,
  mergeChapterCompletionRecord,
  parseQaBootParams,
  readCampaignProgress,
  readLastPlayedSkierId,
  readSavedDevModePref,
  readSavedRunCheckpoint,
  readSavedSteeringPref,
  resolveDevModeEnabled,
  writeCampaignProgress,
  writeLastPlayedSkierId,
  writeSavedDevModePref,
  writeSavedSteeringPref,
  type BookOpenSource,
  type ChapterScoreRecords,
  type GameUICallbacks,
  type MutableLeakCheckStatus,
  type MutableRenderTelemetryStats,
  type OverlayMode,
  type QaFeaturePresetId,
  type SavedSteeringPref,
} from './ui';

const POINTER_DRAG_STEER_SCALE = 3.2;
const LEAK_CHECK_INTERVAL_SEC = 20.0;
const TELEMETRY_SAMPLE_INTERVAL_SEC = 0.2;

export type { CaptureWindowController } from './captureContract';

export interface SkiGameAppHandle {
  dispose(): void;
}

function hasCaptureQueryParam(search: string): boolean {
  if (!search) return false;
  const query = search.startsWith('?') ? search.slice(1) : search;
  return new URLSearchParams(query).get('capture') === '1';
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
  const initialQaBoot = parseQaBootParams(windowSearch);
  const initialPacingMode: PacingExperimentMode =
    initialQaBoot.pacing ?? DEFAULT_PACING_EXPERIMENT_MODE;

  const initialCampaignProgress = readCampaignProgress();
  let highestUnlockedChapter = initialCampaignProgress.highestUnlockedLevel;
  let chapterRecords: ChapterScoreRecords = initialCampaignProgress.chapters;
  let chapterRecordsVersion = 0;
  const initialRawSavedCheckpoint = readSavedRunCheckpoint();
  const resumableInitialCp =
    initialRawSavedCheckpoint &&
    isSavedCheckpointResumable(initialRawSavedCheckpoint, highestUnlockedChapter, devModeEnabled)
      ? initialRawSavedCheckpoint
      : null;
  const initialSelectedChapter =
    resumableInitialCp && resumableInitialCp.campaign.active
      ? resumableInitialCp.campaign.levelNumber
      : highestUnlockedChapter;
  const initialSelectedSkierId =
    resumableInitialCp && getSkierDef(resumableInitialCp.skierId)?.selectable
      ? resumableInitialCp.skierId
      : readLastPlayedSkierId();
  const initialStartStageId =
    getCampaignLevelDef(initialSelectedChapter)?.startStageId ?? DEFAULT_ENTRY_STAGE_ID;

  const sim = new SkiSimulation({
    seed: 1337,
    skierId: initialSelectedSkierId,
    startStageId: initialStartStageId,
    gameMode: 'campaign',
    campaignLevel: initialSelectedChapter,
    progressiveDifficulty: false,
    pacingMode: initialPacingMode,
    eventBus,
    debugDrawEnabled: false,
    blizzardEnabled: false,
    physicsRuntime,
  });
  const renderer = new ThreeRenderer(viewportEl, eventBus, profiler);
  const qaCamera = new QaInspectCamera();
  let activeFeatureId: QaFeaturePresetId = 'none';
  let qaUseEndlessStages = false;
  const audio = new AudioEngine(eventBus, {
    initialMuted: readSavedAudioMutedPref(),
    sampleManifest: DEFAULT_SAMPLE_MANIFEST,
    handbellSamples: DEFAULT_HANDBELL_SAMPLES,
    pickupSamples: DEFAULT_PICKUP_SAMPLES,
    deliveryPaperSamples: DEFAULT_DELIVERY_PAPER_SAMPLES,
    soloCheerSamples: DEFAULT_SOLO_CHEER_SAMPLES,
    fanfareSamples: DEFAULT_FANFARE_SAMPLES,
    goldenGlowSamples: DEFAULT_GOLDEN_GLOW_SAMPLES,
    timeoutWhiteoutSamples: DEFAULT_TIMEOUT_SAMPLES,
  });

  const capabilities = detectDeviceInputCapabilities();
  let disposed = false;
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
  let hasPausedRun = false;
  let captureSavedRunOverride: boolean | null = null;
  let captureActionsSwappedOverride: boolean | undefined = undefined;
  let captureHighestUnlockedOverride: number | null = null;
  let captureChapterRecordsOverride: ChapterScoreRecords | null = null;
  let qaGoalJumpUsed = false;
  let priorBestScoreAtGoalArrival: number | null = null;
  let currentGoalNewBest = false;
  let selectedChapter = initialSelectedChapter;
  let selectedSkierId = initialSelectedSkierId;
  const canPersistCurrentRun = (): boolean => {
    if (
      captureModeActive ||
      activeFeatureId !== 'none' ||
      sim.getForkMode() !== 'normal' ||
      !sim.getAutoTimerEnabled()
    ) {
      return false;
    }
    const st = sim.getState();
    if (st.gameOver || st.gameMode === 'sunset') {
      return false;
    }
    if (
      st.campaign.active &&
      !isChapterUnlocked(st.campaign.levelNumber, highestUnlockedChapter, devModeEnabled)
    ) {
      return false;
    }
    return true;
  };
  const checkpointPersistence = new RunCheckpointPersistenceController({
    getCheckpointSequence: () => sim.getCheckpointSequence(),
    getLatestCheckpoint: () => sim.getLatestCheckpoint(),
    canPersistCurrentRun,
    isResumable: (cp) =>
      isSavedCheckpointResumable(cp, highestUnlockedChapter, devModeEnabled),
  });
  let savedSteeringPref: SavedSteeringPref = readSavedSteeringPref();
  const autoTilt = new AutoTiltController({
    capabilities,
    getSavedPref: () => savedSteeringPref,
    onPersistStandard: () => {
      savedSteeringPref = 'standard';
      writeSavedSteeringPref('standard');
    },
    isTiltEnabled: () => input.tiltEnabled,
    getTiltStatus: () => input.tiltStatus,
    isPermissionGestureBlocked: () => input.tiltPermissionGestureBlocked,
    enableTilt: () => input.enableTilt(),
    disableTilt: () => input.disableTilt(),
    gestureTarget: typeof window !== 'undefined' ? window : null,
    shouldIgnoreClickTarget: (target: unknown) => {
      const closest = (target as { closest?: (selector: string) => unknown } | null)?.closest;
      return typeof closest === 'function'
        ? closest.call(target, '.sg-settings-backdrop, .sg-dev-dock') != null
        : false;
    },
  });
  let telemetryVisible = false;
  let fpsDisplayVisible = false;
  let fpsSampleFrames = 0;
  let fpsSampleSec = 0;
  let measuredDisplayFps = 0;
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
    renderStats.canvasWidth = stats.canvasWidth;
    renderStats.canvasHeight = stats.canvasHeight;
    renderStats.pixelRatio = stats.pixelRatio;
    renderStats.antialias = stats.antialias;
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
    selectedSkierId = state.skierId;
    lastObservedWorldGeneration = state.worldGeneration;
    renderer.resetForNewRun(state);
    ui.resetRunState(state);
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
      if (target === 'gameover') {
        hasPausedRun = false;
        checkpointPersistence.onRunEndedOrCleared();
      }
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
    hasPausedRun = false;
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

  const toggleMute = (): void => {
    if (captureModeActive) return;
    unlockAudioFromGesture();
    const nextMuted = !audio.isMuted();
    audio.setMuted(nextMuted);
    writeSavedAudioMutedPref(nextMuted);
  };

  const openBook = (source: BookOpenSource = 'pointer'): void => {
    if (overlayMode !== 'cover') return;
    overlayMode = 'start'; // Open book immediately (behind any iOS permission dialog)
    autoTilt.attemptOnOpenBook(source);
  };

  const closeBook = (): void => {
    if (overlayMode !== 'start') return;
    overlayMode = 'cover';
  };

  const selectChapter = (levelNumber: number): void => {
    if (isChapterUnlocked(levelNumber, highestUnlockedChapter, devModeEnabled)) {
      selectedChapter = levelNumber;
    }
  };

  let inspectFrozeTimeScale = false;
  let preInspectTimeScale = 1;

  const setInspectMode = (active: boolean): void => {
    if (active && !qaCamera.isActive) {
      preInspectTimeScale = loop.timeScale;
      inspectFrozeTimeScale = overlayMode === 'playing' && loop.timeScale > 0;
      if (inspectFrozeTimeScale) {
        loop.setTimeScale(0);
      }
      input.resetHeldInputs();
      clearIntent();
      qaCamera.enter(sim.getState(), renderer);
      return;
    }
    if (!active && qaCamera.isActive) {
      qaCamera.exit(renderer);
      if (inspectFrozeTimeScale && loop.timeScale === 0) {
        loop.setTimeScale(preInspectTimeScale);
      }
      inspectFrozeTimeScale = false;
      input.resetHeldInputs();
      clearIntent();
    }
  };

  const clearQaInspect = (): void => {
    setInspectMode(false);
    activeFeatureId = 'none';
  };

  const launchQaFeature = (featureId: QaFeaturePresetId, stageIdOverride?: string): void => {
    const preset = getQaFeaturePreset(featureId);
    if (featureId === 'none' || !preset.experiment) {
      clearQaInspect();
      applyStageWalkthroughReset(
        stageIdOverride ?? (qaUseEndlessStages ? sim.getStartStageId() : sim.getState().activeStageId),
        sim.getForkMode(),
      );
      return;
    }
    const curState = sim.getState();
    const targetStageId =
      stageIdOverride !== undefined
        ? stageIdOverride
        : !qaUseEndlessStages
          ? (curState.trailWindow.curr.isGoalStage ? sim.getStartStageId() : curState.activeStageId)
          : activeFeatureId === 'none' &&
              (curState.gameMode === 'campaign' || overlayMode === 'cover' || overlayMode === 'start')
            ? (preset.defaultStageId ?? sim.getStartStageId())
            : sim.getStartStageId();
    activeFeatureId = featureId;
    transitionRun(
      () => {
        sim.reset(currentSeed, sim.getState().skierId, {
          gameMode: 'endless',
          startStageId: targetStageId,
          forkMode: 'lock',
          progressiveDifficulty: false,
          startStationary: true,
          terrainExperiment: preset.experiment,
        });
        sim.seekFeatureForQA('terrain-feature', undefined, { stationary: true });
        return true;
      },
      'play',
      { resetSteerHint: false },
    );
    checkpointPersistence.onNonNormalReset();
  };

  const clearGoalOutcomeTracking = (): void => {
    qaGoalJumpUsed = false;
    priorBestScoreAtGoalArrival = null;
    currentGoalNewBest = false;
  };

  const recordGoalChapterOutcome = (
    levelNumber: number,
    levelScore: number,
    levelMaxScore: number,
  ): void => {
    if (
      captureModeActive ||
      qaGoalJumpUsed ||
      activeFeatureId !== 'none' ||
      sim.getForkMode() !== 'normal' ||
      !sim.getAutoTimerEnabled()
    ) {
      return;
    }
    const stars = evaluateChapterStars(levelScore, levelMaxScore, levelNumber, true);
    if (
      priorBestScoreAtGoalArrival !== null &&
      Math.round(levelScore) > priorBestScoreAtGoalArrival
    ) {
      currentGoalNewBest = true;
    }
    const merged = mergeChapterCompletionRecord(chapterRecords, levelNumber, levelScore, stars);
    if (merged.changed) {
      chapterRecords = merged.records;
      chapterRecordsVersion += 1;
      writeCampaignProgress({
        highestUnlockedLevel: highestUnlockedChapter,
        chapters: chapterRecords,
      });
    }
  };

  const startRun = (chapterNumber?: number): void => {
    const wasPausedRun = hasPausedRun;
    clearQaInspect();
    clearGoalOutcomeTracking();
    qaUseEndlessStages = false;
    const requested =
      typeof chapterNumber === 'number' && Number.isFinite(chapterNumber)
        ? Math.floor(chapterNumber)
        : selectedChapter;
    const targetLevel = isChapterUnlocked(requested, highestUnlockedChapter, devModeEnabled)
      ? requested
      : 1;
    selectedChapter = targetLevel;
    transitionRun(() => {
      sim.setSkier(selectedSkierId);
      const st = sim.getState();
      if (
        wasPausedRun ||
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
    if (!captureModeActive) {
      writeLastPlayedSkierId(selectedSkierId);
    }
    checkpointPersistence.onRunStarted();
  };

  const startEndlessRun = (): void => {
    clearQaInspect();
    qaUseEndlessStages = true;
    transitionRun(() => {
      sim.setSkier(selectedSkierId);
      currentSeed += 1;
      sim.startEndlessMode(currentSeed);
    }, 'play');
    if (!captureModeActive) {
      writeLastPlayedSkierId(selectedSkierId);
    }
    checkpointPersistence.onRunStarted();
  };

  const pauseRun = (): void => {
    if (overlayMode !== 'playing') return;
    hasPausedRun = true;
    checkpointPersistence.flushNow();
    setPlaybackState('paused');
  };

  const resumeRun = (): void => {
    if (overlayMode !== 'paused' && !(overlayMode === 'start' && hasPausedRun)) return;
    if (overlayMode === 'start' && hasPausedRun && selectedSkierId !== sim.getState().skierId) {
      sim.setSkier(selectedSkierId);
      if (!captureModeActive) {
        writeLastPlayedSkierId(selectedSkierId);
      }
    } else {
      selectedSkierId = sim.getState().skierId;
    }
    hasPausedRun = false;
    setPlaybackState('play', { fullInputReset: true });
  };

  const continueSavedRun = (): void => {
    if (overlayMode !== 'start' || hasPausedRun) return;
    const saved = checkpointPersistence.getSavedCheckpoint();
    if (!saved) return;
    clearQaInspect();
    clearGoalOutcomeTracking();
    const targetSkierDef = getSkierDef(selectedSkierId);
    const skierChanged = Boolean(
      targetSkierDef?.selectable && targetSkierDef.id !== saved.skierId,
    );
    const checkpointToRestore: RunCheckpoint =
      skierChanged && targetSkierDef
        ? {
            ...saved,
            skierId: targetSkierDef.id,
            carriedPresents: saved.carriedPresents.slice(0, targetSkierDef.stats.presentCapacity),
          }
        : saved;
    if (!sim.restoreFromCheckpoint(checkpointToRestore, { showContinueBanner: true })) {
      checkpointPersistence.onRestoreFailed();
      ui.showToast('Saved run could not be resumed');
      return;
    }
    const state = sim.getState();
    qaUseEndlessStages = state.gameMode === 'endless' && !state.campaign.active;
    if (typeof saved.world.baseSeed === 'number' && Number.isFinite(saved.world.baseSeed)) {
      currentSeed = saved.world.baseSeed;
    }
    if (
      state.campaign.active &&
      isChapterUnlocked(state.campaign.levelNumber, highestUnlockedChapter, devModeEnabled)
    ) {
      selectedChapter = state.campaign.levelNumber;
    }
    if (!captureModeActive) {
      writeLastPlayedSkierId(state.skierId);
    }
    hasPausedRun = false;
    checkpointPersistence.onRestoredFromSavedRun(checkpointToRestore);
    if (skierChanged) {
      checkpointPersistence.onRunStarted();
    }
    syncPostResetPresentation();
    renderer.snapAtmosphere();
    setPlaybackState('play', { fullInputReset: true, resetSteerHint: false });
  };

  const restartRun = (): void => {
    clearQaInspect();
    clearGoalOutcomeTracking();
    transitionRun(() => {
      currentSeed += 1;
      if (sim.getState().gameMode === 'campaign') {
        qaUseEndlessStages = false;
        sim.reset(currentSeed, sim.getState().skierId, {
          gameMode: 'campaign',
          campaignLevel: 1,
          forkMode: devModeEnabled ? sim.getForkMode() : 'normal',
        });
      } else {
        qaUseEndlessStages = true;
        sim.startEndlessMode(currentSeed);
      }
    }, 'play');
    if (!captureModeActive) {
      writeLastPlayedSkierId(sim.getState().skierId);
    }
    checkpointPersistence.onRunStarted();
  };

  const resetToMenu = (targetOverlay: 'start' | 'cover' = 'start'): void => {
    clearQaInspect();
    clearGoalOutcomeTracking();
    qaUseEndlessStages = false;
    const targetLevel = isChapterUnlocked(selectedChapter, highestUnlockedChapter, devModeEnabled)
      ? selectedChapter
      : 1;
    transitionRun(() => {
      sim.reset(currentSeed, selectedSkierId, {
        gameMode: 'campaign',
        campaignLevel: targetLevel,
        forkMode: devModeEnabled ? sim.getForkMode() : 'normal',
      });
    }, targetOverlay);
    checkpointPersistence.onNonNormalReset();
  };

  const returnToMenu = (): void => {
    if (overlayMode === 'paused') {
      setInspectMode(false);
      checkpointPersistence.flushNow();
      const st = sim.getState();
      selectedSkierId = st.skierId;
      if (
        st.campaign.active &&
        isChapterUnlocked(st.campaign.levelNumber, highestUnlockedChapter, devModeEnabled)
      ) {
        selectedChapter = st.campaign.levelNumber;
      } else if (!st.campaign.active) {
        selectedChapter = highestUnlockedChapter;
      }
      hasPausedRun = true;
      setPlaybackState('start', { fullInputReset: true });
      return;
    }
    resetToMenu('start');
  };

  const applyStageWalkthroughReset = (stageId: string, forkMode: TrailForkMode): void => {
    if (!qaUseEndlessStages) {
      const targetLevel = sim.getCurrentCampaignLevel();
      const levelDef = getCampaignLevelDef(targetLevel);
      const keepEntry = stageId === QA_LEVEL_ENTRY_STAGE_VALUE;
      const resolvedStageId =
        keepEntry || stageId === GOAL_STAGE_ID
          ? (levelDef?.startStageId ?? sim.getStartStageId())
          : stageId;
      transitionRun(() => {
        sim.reset(currentSeed, sim.getState().skierId, {
          gameMode: 'campaign',
          campaignLevel: targetLevel,
          startStageId: resolvedStageId,
          startWithLevelEntry: keepEntry,
          forkMode,
        });
      }, 'preserveStartOrPlay');
      checkpointPersistence.onNonNormalReset();
      return;
    }
    transitionRun(() => {
      sim.reset(currentSeed, sim.getState().skierId, {
        startStageId: stageId,
        gameMode: 'endless',
        forkMode,
        progressiveDifficulty: forkMode === 'normal',
      });
    }, 'preserveStartOrPlay');
    checkpointPersistence.onNonNormalReset();
  };

  const togglePause = (): void => {
    if (qaCamera.isActive) {
      setInspectMode(false);
      return;
    }
    if (overlayMode === 'playing') {
      pauseRun();
    } else if (overlayMode === 'paused') {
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

  const setTelemetryVisible = (visible: boolean): void => {
    telemetryVisible = visible;
    if (telemetryVisible) {
      refreshRenderStats();
      if (!leakStatus.hasRun) {
        runAndStoreLeakCheck();
      }
      telemetrySampleAccumSec = 0;
    }
  };

  const toggleTelemetry = (): void => {
    setTelemetryVisible(!telemetryVisible);
  };

  const setTiltEnabled = (enabled: boolean): void => {
    autoTilt.markAttempted();
    autoTilt.cancelAutoTilt();
    if (enabled) {
      // Invoke enableTilt() synchronously inside the UI click handler for iOS gesture activation
      void input.enableTilt().then((status) => {
        if (disposed) return;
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
    priorBestScoreAtGoalArrival = chapterRecords[ev.levelNumber]?.bestScore ?? null;
    currentGoalNewBest = false;
    if (!devModeEnabled) {
      const nextUnlocked = computeNextUnlockedChapter(highestUnlockedChapter, ev.levelNumber);
      if (nextUnlocked > highestUnlockedChapter) {
        highestUnlockedChapter = writeCampaignProgress({
          highestUnlockedLevel: nextUnlocked,
          chapters: chapterRecords,
        }).highestUnlockedLevel;
      }
    }
    recordGoalChapterOutcome(ev.levelNumber, ev.levelScore, sim.getState().campaign.levelMaxScore);
    const nextLevel = Math.min(CAMPAIGN_LEVEL_COUNT, ev.levelNumber + 1);
    if (isChapterUnlocked(nextLevel, highestUnlockedChapter, devModeEnabled)) {
      selectedChapter = nextLevel;
    }
  });

  const unsubPresentDelivered = eventBus.on('PRESENT_DELIVERED', (ev) => {
    const c = sim.getState().campaign;
    if (!c.active || !c.inGoalStage) return;
    const updatedLevelScore = Math.max(c.levelScore, ev.totalScore - c.levelStartScore);
    recordGoalChapterOutcome(c.levelNumber, updatedLevelScore, c.levelMaxScore);
  });

  const unsubLevelStarted = eventBus.on('LEVEL_STARTED', (ev) => {
    if (ev.reason !== 'qa') {
      clearGoalOutcomeTracking();
    }
  });

  const uiCallbacks: GameUICallbacks = {
    onOpenBook: openBook,
    onCloseBook: closeBook,
    onSelectChapter: selectChapter,
    onStart: startRun,
    onStartEndless: startEndlessRun,
    onResume: resumeRun,
    onContinueSavedRun: continueSavedRun,
    onRestart: restartRun,
    onReturnToMenu: returnToMenu,
    onSelectSkier: (skierId: string) => {
      selectedSkierId = skierId;
      if (!hasPausedRun) {
        sim.setSkier(skierId);
      }
    },
    onTogglePause: togglePause,
    onToggleMute: toggleMute,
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
    clearQaInspect();
    clearGoalOutcomeTracking();
    qaUseEndlessStages = false;
    clearAllSavedState();
    clearSavedAudioMutedPref();
    audio.setMuted(false);
    highestUnlockedChapter = 1;
    chapterRecords = {};
    chapterRecordsVersion += 1;
    selectedChapter = 1;
    selectedSkierId = DEFAULT_SKIER_ID;
    savedSteeringPref = 'auto';
    autoTilt.reset();
    fpsDisplayVisible = false;
    telemetryVisible = false;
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
        pacingMode: DEFAULT_PACING_EXPERIMENT_MODE,
      });
    }, 'cover');
    checkpointPersistence.onRunEndedOrCleared();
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
              clearQaInspect();
              qaUseEndlessStages = false;
              selectedChapter = levelNumber;
              transitionRun(() => {
                sim.startCampaignLevel(levelNumber, 'qa');
              }, 'preserveStartOrPlay');
              checkpointPersistence.onNonNormalReset();
            },
            onSelectStage: (stageId: string) => {
              if (stageId === GOAL_STAGE_ID) {
                clearQaInspect();
                qaUseEndlessStages = false;
                const switchedMode = !sim.getState().campaign.active;
                if (switchedMode) {
                  sim.startCampaignLevel(sim.getCurrentCampaignLevel(), 'qa');
                }
                if (sim.jumpToGoalStageForQA()) {
                  qaGoalJumpUsed = true;
                  transitionRun(() => true, 'play', { resetSteerHint: false });
                  checkpointPersistence.onNonNormalReset();
                } else if (switchedMode) {
                  syncPostResetPresentation();
                  checkpointPersistence.onNonNormalReset();
                }
                return;
              }
              if (stageId === QA_LEVEL_ENTRY_STAGE_VALUE) {
                clearQaInspect();
                qaUseEndlessStages = false;
                const targetLevel = sim.getCurrentCampaignLevel();
                selectedChapter = targetLevel;
                transitionRun(() => {
                  sim.startCampaignLevel(targetLevel, 'qa');
                }, 'preserveStartOrPlay');
                checkpointPersistence.onNonNormalReset();
                return;
              }
              if (activeFeatureId !== 'none') {
                launchQaFeature(activeFeatureId, stageId);
              } else {
                applyStageWalkthroughReset(stageId, sim.getForkMode());
              }
            },
            onSelectFeature: (featureId: QaFeaturePresetId) => {
              launchQaFeature(featureId);
            },
            onResetFeature: () => {
              if (activeFeatureId !== 'none') {
                if (parseQaBootParams(windowSearch).seed === null) {
                  currentSeed = (Math.imul(currentSeed, 1664525) + 1013904223) >>> 0;
                }
                launchQaFeature(activeFeatureId, sim.getStartStageId());
              }
            },
            onSelectPacingMode: (mode: PacingExperimentMode) => {
              clearQaInspect();
              const st = sim.getState();
              transitionRun(() => {
                if (st.gameMode === 'campaign' && st.campaign.active) {
                  sim.reset(currentSeed, st.skierId, {
                    gameMode: 'campaign',
                    campaignLevel: st.campaign.levelNumber,
                    pacingMode: mode,
                  });
                } else {
                  sim.reset(currentSeed, st.skierId, {
                    gameMode: st.gameMode,
                    startStageId: sim.getStartStageId(),
                    forkMode: sim.getForkMode(),
                    progressiveDifficulty: sim.getProgressiveDifficulty(),
                    pacingMode: mode,
                  });
                }
              }, 'preserveStartOrPlay');
              checkpointPersistence.onNonNormalReset();
            },
            onToggleInspectMode: () => {
              setInspectMode(!qaCamera.isActive);
            },
            onResetInspectCamera: () => {
              qaCamera.resetView(sim.getState(), renderer);
            },
            onSelectStageFlow: (flow: TrailForkMode) => {
              clearQaInspect();
              sim.setAutoTimerEnabled(flow === 'normal');
              const cur = sim.getState();
              const curStageTarget =
                !qaUseEndlessStages && cur.trailWindow.curr.isLevelEntry
                  ? QA_LEVEL_ENTRY_STAGE_VALUE
                  : cur.trailWindow.curr.isGoalStage
                    ? sim.getStartStageId()
                    : cur.activeStageId;
              applyStageWalkthroughReset(curStageTarget, flow);
            },
            onSetAutoTimerEnabled: (autoEnabled: boolean) => {
              sim.setAutoTimerEnabled(autoEnabled);
            },
            onSetFpsDisplayEnabled: (fpsEnabled: boolean) => {
              fpsDisplayVisible = fpsEnabled;
            },
            onSetTelemetryEnabled: setTelemetryVisible,
            onSetTimeScale: (scale: number) => {
              loop.setTimeScale(scale);
            },
            onStepSingleTick: () => {
              if (overlayMode === 'playing' && !sim.getState().paused) {
                loop.requestStep(1);
              }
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
    fpsDisplayVisible = false;
    telemetryVisible = false;
    ui.setClockScrubEnabled(false);
    clearQaInspect();

    if (loop.timeScale !== 1) {
      loop.setTimeScale(1);
    }
    if (!sim.getAutoTimerEnabled()) {
      sim.setAutoTimerEnabled(true);
    }
    const curState = sim.getState();
    if (overlayMode === 'start' || overlayMode === 'cover') {
      if (
        sim.getForkMode() !== 'normal' ||
        (!hasPausedRun && !curState.campaign.active)
      ) {
        resetToMenu(overlayMode);
      }
    } else if (
      (overlayMode === 'playing' || overlayMode === 'paused') &&
      sim.getForkMode() !== 'normal'
    ) {
      resetToMenu('start');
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
    fpsDisplayVisible: false,
    displayFps: 0,
    muted: audio.isMuted(),
    tiltEnabled: false,
    tiltStatus: input.tiltStatus,
    lastInputSource: 'none' as 'none' | 'keyboard' | 'touch',
    overlayMode: 'cover' as OverlayMode,
    hasPausedRun: false,
    hasSavedRun: false,
    actionsSwapped: undefined as boolean | undefined,
    selectedChapter: initialSelectedChapter,
    selectedSkierId: initialSelectedSkierId,
    highestUnlockedChapter: 1,
    allChaptersUnlocked: true,
    chapterRecords: chapterRecords as ChapterScoreRecords,
    chapterRecordsVersion: 0,
    goalNewBest: false,
    projectWorldToScreen: renderer.projectWorldToScreen,
  };
  const devPanelUpdateData = {
    simState: sim.getState(),
    overlayMode: 'cover' as OverlayMode,
    selectedStageId: sim.getStartStageId(),
    stageFlow: sim.getForkMode(),
    autoTimerEnabled: sim.getAutoTimerEnabled(),
    fpsDisplayEnabled: false,
    telemetryEnabled: false,
    timeScale: 1,
    campaignLevel: sim.getCurrentCampaignLevel(),
    selectedFeatureId: activeFeatureId as QaFeaturePresetId,
    pacingMode: sim.getPacingMode(),
    inspectModeActive: qaCamera.isActive,
  };

  const syncHudAndDevPanel = (
    simState: ReturnType<SkiSimulation['getState']>,
    frameDtSec: number,
  ): void => {
    profiler.getSnapshot(profilerSnapshot);
    uiUpdateData.simState = simState;
    uiUpdateData.hasSteered = input.hasSteered;
    uiUpdateData.debugDrawEnabled = simState.debugDraw.enabled;
    uiUpdateData.telemetryVisible = telemetryVisible;
    uiUpdateData.fpsDisplayVisible = fpsDisplayVisible;
    uiUpdateData.displayFps = measuredDisplayFps > 0 ? measuredDisplayFps : profilerSnapshot.fps;
    uiUpdateData.muted = audio.isMuted();
    uiUpdateData.tiltEnabled = input.tiltEnabled;
    uiUpdateData.tiltStatus = input.tiltStatus;
    uiUpdateData.lastInputSource = lastInputSource;
    uiUpdateData.overlayMode = overlayMode;
    uiUpdateData.hasPausedRun = hasPausedRun;
    uiUpdateData.hasSavedRun =
      captureSavedRunOverride ??
      (!hasPausedRun && checkpointPersistence.hasResumableSavedRun());
    uiUpdateData.actionsSwapped = captureActionsSwappedOverride;
    uiUpdateData.selectedChapter = selectedChapter;
    uiUpdateData.selectedSkierId = selectedSkierId;
    uiUpdateData.highestUnlockedChapter = captureHighestUnlockedOverride ?? highestUnlockedChapter;
    uiUpdateData.allChaptersUnlocked = true;
    uiUpdateData.chapterRecords = captureChapterRecordsOverride ?? chapterRecords;
    uiUpdateData.chapterRecordsVersion = chapterRecordsVersion;
    uiUpdateData.goalNewBest = currentGoalNewBest;
    ui.update(uiUpdateData, frameDtSec);
    if (devPanel) {
      const currSeg = simState.trailWindow.curr;
      if (activeFeatureId === 'none' && simState.gameMode === 'endless' && !simState.campaign.active) {
        qaUseEndlessStages = true;
      }
      const effectiveCampaignLevel = qaUseEndlessStages ? 0 : sim.getCurrentCampaignLevel();
      devPanelUpdateData.simState = simState;
      devPanelUpdateData.overlayMode = overlayMode;
      devPanelUpdateData.selectedStageId =
        effectiveCampaignLevel > 0 && (currSeg.isGoalStage || simState.campaign.inGoalStage)
          ? GOAL_STAGE_ID
          : effectiveCampaignLevel > 0 && currSeg.isLevelEntry
            ? QA_LEVEL_ENTRY_STAGE_VALUE
            : simState.activeStageId;
      devPanelUpdateData.stageFlow = sim.getForkMode();
      devPanelUpdateData.autoTimerEnabled = sim.getAutoTimerEnabled();
      devPanelUpdateData.fpsDisplayEnabled = fpsDisplayVisible;
      devPanelUpdateData.telemetryEnabled = telemetryVisible;
      devPanelUpdateData.timeScale = loop.timeScale;
      devPanelUpdateData.campaignLevel = effectiveCampaignLevel;
      devPanelUpdateData.selectedFeatureId = activeFeatureId;
      devPanelUpdateData.pacingMode = sim.getPacingMode();
      devPanelUpdateData.inspectModeActive = qaCamera.isActive;
      devPanel.update(devPanelUpdateData);
    }
  };

  let lastObservedTiltStatus = input.tiltStatus;

  loop = new FixedLoop({
    fixedDt: FIXED_DT,
    maxSubSteps: 5,
    profiler,
    onBeforeFrame: (rawDtSec: number) => {
      lastRawDtSec = rawDtSec;
      if (rawDtSec > 0) {
        fpsSampleFrames += 1;
        fpsSampleSec += rawDtSec;
        if (fpsSampleSec >= 0.25) {
          measuredDisplayFps = fpsSampleFrames / fpsSampleSec;
          fpsSampleFrames = 0;
          fpsSampleSec = 0;
        } else if (measuredDisplayFps === 0) {
          measuredDisplayFps = 1 / rawDtSec;
        }
      }
      const simStateBeforeInput = sim.getState();
      const isActivelyPlaying =
        overlayMode === 'playing' && !simStateBeforeInput.paused && !qaCamera.isActive;
      input.sampleFrameInto(inputFrame, isActivelyPlaying);
      if (inputFrame.lastInputSource !== 'none') {
        lastInputSource = inputFrame.lastInputSource;
      }

      const curTiltStatus = input.tiltStatus;
      if (curTiltStatus !== lastObservedTiltStatus) {
        if (curTiltStatus === 'no-sensor' && autoTilt.isAutoActivated) {
          autoTilt.cancelAutoTilt();
          input.disableTilt(); // Silent fallback to Standard without warning badge/toast
        }
        lastObservedTiltStatus = input.tiltStatus;
      }

      // If auto-tilt was chosen (e.g. iPad with keyboard-only Bluetooth pairing) and the user
      // steers/pushes off with a physical keyboard key, silently drop auto-tilt back to Standard.
      if (savedSteeringPref === 'auto' && inputFrame.lastInputSource === 'keyboard') {
        if (autoTilt.isAutoActivated && input.tiltEnabled) {
          autoTilt.cancelAutoTilt();
          input.disableTilt();
          lastObservedTiltStatus = input.tiltStatus;
        } else if (autoTilt.isRetryPending) {
          autoTilt.cancelAutoTilt();
        }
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

      if (overlayMode !== 'playing' || simState.paused || qaCamera.isActive) {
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
      const nextState = sim.getState();
      const nextGen = nextState.worldGeneration;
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
      if (nextState.gameOver && overlayMode === 'playing') {
        setPlaybackState('gameover');
      }
    },
    onRender: (alpha: number, frameDtSec: number) => {
      const simState = sim.getState();
      qaCamera.sync(simState, renderer, lastRawDtSec);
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

      syncHudAndDevPanel(simState, frameDtSec);
      checkpointPersistence.poll();
    },
  });

  // Start paused on the Start / Skier Select card while streaming the 3D scene behind it
  sim.setPaused(true);
  loop.pause();
  syncDevPanel(devModeEnabled);

  qaCamera.attach(viewportEl, window);
  input.attach(window, viewportEl);
  if (
    savedSteeringPref === 'tilt' &&
    !input.tiltRequiresPermission &&
    input.tiltStatus === 'inactive'
  ) {
    autoTilt.markAttempted();
    void input.enableTilt();
  }

  const handleResize = (): void => {
    const w = viewportEl.clientWidth || window.innerWidth;
    const h = viewportEl.clientHeight || window.innerHeight;
    renderer.resize(w, h);
    input.setViewportSize(w, h);
    ui.setViewportSize(w, h);
  };

  const handleBlur = (): void => {
    qaCamera.clearInputs();
    input.resetHeldInputs();
    clearIntent();
    if (overlayMode === 'playing' && !qaCamera.isActive) {
      pauseRun();
    }
  };

  const handleVisibilityChange = (): void => {
    if (document.hidden) {
      audio.setSuspended(true);
      qaCamera.clearInputs();
      input.resetHeldInputs();
      clearIntent();
      wakeLock.release();
      checkpointPersistence.flushNow();
      if (overlayMode === 'playing' && !qaCamera.isActive) {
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

  if (!hasCaptureQueryParam(windowSearch)) {
    const qaBoot = parseQaBootParams(windowSearch);
    if (qaBoot.hasAny) {
      const rawDev = new URLSearchParams(
        windowSearch.startsWith('?') ? windowSearch.slice(1) : windowSearch,
      )
        .get('dev')
        ?.trim()
        .toLowerCase();
      if (rawDev !== '0' && rawDev !== 'false' && !devModeEnabled) {
        setDevModeEnabled(true, false);
      }
      if (qaBoot.seed !== null) {
        currentSeed = qaBoot.seed;
      }
      if (qaBoot.feature && qaBoot.feature !== 'none') {
        const bootStageId = qaBoot.stage ?? getQaFeaturePreset(qaBoot.feature).defaultStageId;
        qaUseEndlessStages =
          bootStageId !== undefined ? getStageDef(bootStageId)?.baseStageId === undefined : true;
        launchQaFeature(qaBoot.feature, bootStageId);
      } else if (qaBoot.stage) {
        qaUseEndlessStages = getStageDef(qaBoot.stage)?.baseStageId === undefined;
        transitionRun(
          () => {
            sim.reset(currentSeed, sim.getState().skierId, {
              gameMode: 'endless',
              startStageId: qaBoot.stage!,
              forkMode: 'lock',
              progressiveDifficulty: false,
              startStationary: true,
            });
          },
          'play',
          { resetSteerHint: false },
        );
      }
      if (qaBoot.tod !== null) {
        sim.setAutoTimerEnabled(false);
        sim.setClockElapsedRatioForQA(qaBoot.tod);
      }
      if (qaBoot.blizzard !== null) {
        sim.setBlizzardEnabled(qaBoot.blizzard);
        sim.syncWeatherImmediateForQA();
      }
      if (qaBoot.debug !== null) {
        sim.setDebugDrawEnabled(qaBoot.debug);
      }
      if (qaBoot.inspect) {
        setInspectMode(true);
      }
      if (qaBoot.qaOpen) {
        (devPanel as DevPanel | null)?.setOpen(true);
      }
      checkpointPersistence.onNonNormalReset();
      renderer.snapAtmosphere();
    }
  }

  // Dev-only / `?capture=1` deterministic visual frame-capture harness
  const disposeCaptureHarness = captureEnabled
    ? installCaptureHarness({
        sim,
        renderer,
        input,
        loop,
        ui,
        hudRootEl,
        clearIntent,
        syncPostResetPresentation,
        syncUiForCapture: (frameDtSec: number) => {
          if (telemetryVisible) {
            refreshRenderStats();
            if (!leakStatus.hasRun) {
              runAndStoreLeakCheck();
            }
          }
          syncHudAndDevPanel(sim.getState(), frameDtSec);
        },
        setCurrentSeed: (seed: number) => {
          currentSeed = seed;
        },
        setSelectedChapter: (level: number) => {
          selectedChapter = level;
        },
        getOverlayMode: () => overlayMode,
        setOverlayMode: (mode: OverlayMode) => {
          overlayMode = mode;
        },
        setHasPausedRun: (paused: boolean) => {
          hasPausedRun = paused;
        },
        setHasSavedRun: (saved: boolean) => {
          captureSavedRunOverride = saved;
        },
        setActionsSwapped: (swapped: boolean | undefined) => {
          captureActionsSwappedOverride = swapped;
        },
        setCaptureChapterProgress: (
          highestUnlocked: number | null,
          records: ChapterScoreRecords | null,
        ) => {
          captureHighestUnlockedOverride = highestUnlocked;
          captureChapterRecordsOverride = records;
          chapterRecordsVersion += 1;
        },
        setTelemetryVisible,
        setFpsDisplayVisible: (visible: boolean) => {
          fpsDisplayVisible = visible;
          if (visible && measuredDisplayFps <= 0) {
            measuredDisplayFps = 60;
          }
        },
        setDevPanelForCapture: (open: boolean) => {
          setDevModeEnabled(open, false);
          if (open) {
            devPanel?.setOpen(true);
          }
        },
        onEnterCaptureMode: () => {
          captureModeActive = true;
          captureSavedRunOverride = false;
          captureActionsSwappedOverride = undefined;
          captureHighestUnlockedOverride = null;
          captureChapterRecordsOverride = null;
          chapterRecordsVersion += 1;
          checkpointPersistence.onNonNormalReset();
          clearQaInspect();
          removeGestureUnlockListeners();
        },
      })
    : null;

  return {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      disposeCaptureHarness?.();
      loop.stop();
      removeGestureUnlockListeners();
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      wakeLock.dispose();
      autoTilt.dispose();
      qaCamera.detach();
      input.detach();
      devPanel?.dispose();
      devPanel = null;
      unsubGoalReached();
      unsubPresentDelivered();
      unsubLevelStarted();
      ui.dispose();
      audio.dispose();
      renderer.dispose();
      checkpointPersistence.dispose();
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
    let pageHidden = false;
    let mountedApp: SkiGameAppHandle | null = null;
    let bootedRuntime: JoltRuntime | null = null;
    const teardown = (): void => {
      pageHidden = true;
      mountedApp?.dispose();
      mountedApp = null;
      bootedRuntime?.dispose();
      bootedRuntime = null;
    };
    window.addEventListener('pagehide', teardown, { once: true });

    void bootPhysicsRuntime()
      .then((physicsRuntime) => {
        if (pageHidden) {
          physicsRuntime.dispose();
          return;
        }
        bootedRuntime = physicsRuntime;
        mountedApp = mountSkiGame(viewportEl, hudRootEl, physicsRuntime);
      })
      .catch((err) => {
        window.removeEventListener('pagehide', teardown);
        if (pageHidden) return;
        console.error('Failed to initialize physics runtime:', err);
        renderBootErrorCard(hudRootEl);
      });
  }
}
