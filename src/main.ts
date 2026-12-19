/// <reference types="vite/client" />
import initJolt from 'jolt-physics/wasm';
import joltWasmUrl from 'jolt-physics/jolt-physics.wasm.wasm?url';
import { PUSH_OFF_TUNING } from './content/campaignLevels';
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
  type GameMode,
  type MutablePlayerIntent,
  type SimEventMap,
} from './sim/contracts';
import { JoltRuntime, type JoltModule } from './sim/physics/joltRuntime';
import { SkiSimulation, type TrailForkMode } from './sim/skiSimulation';
import {
  DevPanel,
  GameUI,
  createLeakCheckStatus,
  createRenderTelemetryStats,
  readSavedDevModePref,
  resolveDevModeEnabled,
  writeSavedDevModePref,
  type GameUICallbacks,
  type MutableLeakCheckStatus,
  type MutableRenderTelemetryStats,
  type OverlayMode,
} from './ui';

const POINTER_DRAG_STEER_SCALE = 3.2;
const LEAK_CHECK_INTERVAL_SEC = 20.0;
const TELEMETRY_SAMPLE_INTERVAL_SEC = 0.2;
const TILT_PREF_STORAGE_KEY = 'skigame:tiltSteering';

function readSavedTiltPref(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(TILT_PREF_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeSavedTiltPref(enabled: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TILT_PREF_STORAGE_KEY, enabled ? 'true' : 'false');
    }
  } catch {
    // Ignore storage failures in private browsing / restricted WebViews
  }
}

export interface SkiGameAppHandle {
  dispose(): void;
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
  let devModeEnabled = resolveDevModeEnabled(
    isDevBuild,
    typeof window !== 'undefined' ? window.location.search : '',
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

  let currentSeed = 1337;
  let activeMode: GameMode = 'campaign';
  let activeCampaignLevel = 1;
  let selectedStageId: string = DEFAULT_ENTRY_STAGE_ID;
  let stageFlow: TrailForkMode = 'normal';
  let autoTimerEnabled = true;
  let timeScale = 1;
  let overlayMode: OverlayMode = 'start';
  let debugDrawEnabled = false;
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
    sim.setAutoTimerEnabled(autoTimerEnabled);
    sim.setDebugDrawEnabled(debugDrawEnabled);
    lastObservedWorldGeneration = sim.getState().worldGeneration;
    renderer.resetForNewRun(sim.getState());
    ui.resetRunState();
    profiler.resetPeaks();
  };

  const startRun = (): void => {
    activeMode = 'campaign';
    activeCampaignLevel = 1;
    const st = sim.getState();
    if (
      !st.campaign.active ||
      st.campaign.levelNumber !== 1 ||
      st.tickCount > 0 ||
      st.timeRemainingSec !== st.maxTimeSec
    ) {
      sim.startCampaignLevel(1, 'start');
      syncPostResetPresentation();
    }
    overlayMode = 'playing';
    clearIntent();
    input.resetAll();
    input.resetHasSteered();
    sim.setPaused(false);
    loop.resetAccumulator();
    loop.resume();
    wakeLock.acquire();
  };

  const startEndlessRun = (): void => {
    activeMode = 'endless';
    currentSeed += 1;
    clearIntent();
    input.resetAll();
    input.resetHasSteered();
    sim.startEndlessMode(currentSeed);
    syncPostResetPresentation();
    sim.setPaused(false);
    overlayMode = 'playing';
    loop.resetAccumulator();
    loop.resume();
    wakeLock.acquire();
  };

  const retryCampaignLevel = (): void => {
    if (!sim.getState().campaign.active) return;
    clearIntent();
    input.resetAll();
    input.resetHasSteered();
    sim.retryCurrentLevel();
    syncPostResetPresentation();
    sim.setPaused(false);
    overlayMode = 'playing';
    loop.resetAccumulator();
    loop.resume();
    wakeLock.acquire();
  };

  const pauseRun = (): void => {
    if (overlayMode !== 'playing') return;
    overlayMode = 'paused';
    clearIntent();
    input.resetHeldInputs();
    sim.setPaused(true);
    loop.pause();
    wakeLock.release();
  };

  const resumeRun = (): void => {
    if (overlayMode !== 'paused') return;
    overlayMode = 'playing';
    clearIntent();
    input.resetAll();
    sim.setPaused(false);
    loop.resetAccumulator();
    loop.resume();
    wakeLock.acquire();
  };

  const restartRun = (): void => {
    currentSeed += 1;
    clearIntent();
    input.resetAll();
    input.resetHasSteered();
    if (activeMode === 'campaign' || sim.getState().gameMode === 'campaign') {
      activeMode = 'campaign';
      activeCampaignLevel = 1;
      sim.reset(currentSeed, sim.getState().skierId, {
        gameMode: 'campaign',
        campaignLevel: 1,
        forkMode: devModeEnabled ? stageFlow : 'normal',
      });
    } else {
      activeMode = 'endless';
      sim.startEndlessMode(currentSeed);
    }
    syncPostResetPresentation();
    sim.setPaused(false);
    overlayMode = 'playing';
    loop.resetAccumulator();
    loop.resume();
    wakeLock.acquire();
  };

  const returnToMenu = (): void => {
    activeMode = 'campaign';
    activeCampaignLevel = 1;
    if (!devModeEnabled) {
      stageFlow = 'normal';
      selectedStageId = DEFAULT_ENTRY_STAGE_ID;
    }
    clearIntent();
    input.resetAll();
    input.resetHasSteered();
    sim.reset(currentSeed, sim.getState().skierId, {
      gameMode: 'campaign',
      campaignLevel: 1,
      forkMode: devModeEnabled ? stageFlow : 'normal',
    });
    syncPostResetPresentation();
    sim.setPaused(true);
    overlayMode = 'start';
    loop.pause();
    wakeLock.release();
  };

  const applyStageWalkthroughReset = (): void => {
    activeMode = 'endless';
    clearIntent();
    input.resetAll();
    input.resetHasSteered();
    sim.reset(currentSeed, sim.getState().skierId, {
      startStageId: selectedStageId,
      gameMode: 'endless',
      forkMode: stageFlow,
      progressiveDifficulty: stageFlow === 'normal',
    });
    syncPostResetPresentation();
    loop.resetAccumulator();
    if (overlayMode === 'start') {
      sim.setPaused(true);
      loop.pause();
    } else {
      overlayMode = 'playing';
      sim.setPaused(false);
      loop.resume();
      wakeLock.acquire();
    }
  };

  const togglePause = (): void => {
    if (overlayMode === 'playing') {
      pauseRun();
    } else if (overlayMode === 'paused') {
      resumeRun();
    }
  };

  const toggleBlizzard = (): void => {
    const next = !sim.getState().activeWeather.blizzardEnabled;
    sim.setBlizzardEnabled(next);
  };

  const toggleDebugDraw = (): void => {
    debugDrawEnabled = !debugDrawEnabled;
    sim.setDebugDrawEnabled(debugDrawEnabled);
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
    if (enabled) {
      // Invoke enableTilt() synchronously inside the UI click handler for iOS gesture activation
      void input.enableTilt().then((status) => {
        if (status === 'waiting' || status === 'active') {
          writeSavedTiltPref(true);
        } else if (status === 'denied' || status === 'insecure' || status === 'unsupported') {
          writeSavedTiltPref(false);
        }
      });
    } else {
      input.disableTilt();
      writeSavedTiltPref(false);
    }
  };

  let devPanel: DevPanel | null = null;

  const uiCallbacks: GameUICallbacks = {
    onStart: startRun,
    onStartEndless: startEndlessRun,
    onResume: resumeRun,
    onRestart: restartRun,
    onRetryLevel: retryCampaignLevel,
    onReturnToMenu: returnToMenu,
    onSelectSkier: (skierId: string) => {
      sim.setSkier(skierId);
    },
    onTogglePause: togglePause,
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

  const ui = new GameUI(hudRootEl, eventBus, uiCallbacks);

  const syncDevPanel = (enabled: boolean): void => {
    if (enabled) {
      if (!devPanel) {
        devPanel = new DevPanel(
          hudRootEl,
          {
            onSelectCampaignLevel: (levelNumber: number) => {
              activeMode = 'campaign';
              activeCampaignLevel = levelNumber;
              clearIntent();
              input.resetAll();
              input.resetHasSteered();
              sim.startCampaignLevel(levelNumber, 'qa');
              syncPostResetPresentation();
              loop.resetAccumulator();
              if (overlayMode === 'start') {
                sim.setPaused(true);
                loop.pause();
              } else {
                overlayMode = 'playing';
                sim.setPaused(false);
                loop.resume();
                wakeLock.acquire();
              }
            },
            onJumpToGoal: () => {
              clearIntent();
              input.resetAll();
              if (!sim.getState().campaign.active) {
                activeMode = 'campaign';
                sim.startCampaignLevel(activeCampaignLevel, 'qa');
              }
              if (sim.jumpToGoalStageForQA()) {
                syncPostResetPresentation();
                overlayMode = 'playing';
                sim.setPaused(false);
                loop.resetAccumulator();
                loop.resume();
                wakeLock.acquire();
              }
            },
            onSelectStage: (stageId: string) => {
              selectedStageId = stageId;
              applyStageWalkthroughReset();
            },
            onSelectStageFlow: (flow: TrailForkMode) => {
              stageFlow = flow;
              autoTimerEnabled = flow === 'normal';
              applyStageWalkthroughReset();
            },
            onSetAutoTimerEnabled: (autoEnabled: boolean) => {
              autoTimerEnabled = autoEnabled;
              sim.setAutoTimerEnabled(autoEnabled);
            },
            onSetTimeScale: (scale: number) => {
              timeScale = scale;
              loop.setTimeScale(scale);
            },
            onStepSingleTick: () => {
              if (overlayMode === 'playing' && !sim.getState().paused) {
                loop.requestStep(1);
              }
            },
            onDisableDevMode: () => {
              setDevModeEnabled(false, true);
            },
          },
          typeof window !== 'undefined' ? window : null,
        );
      }
      selectedStageId = sim.getStartStageId();
      stageFlow = sim.getForkMode();
      ui.setClockScrubEnabled(true);
      return;
    }

    devPanel?.dispose();
    devPanel = null;
    ui.setClockScrubEnabled(false);

    if (timeScale !== 1) {
      timeScale = 1;
      loop.setTimeScale(1);
    }
    if (!autoTimerEnabled) {
      autoTimerEnabled = true;
      sim.setAutoTimerEnabled(true);
    }
    if (overlayMode === 'start' && (stageFlow !== 'normal' || selectedStageId !== DEFAULT_ENTRY_STAGE_ID)) {
      selectedStageId = DEFAULT_ENTRY_STAGE_ID;
      stageFlow = 'normal';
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
    tiltEnabled: false,
    tiltStatus: input.tiltStatus,
    lastInputSource: 'none' as 'none' | 'keyboard' | 'touch',
    overlayMode: 'start' as OverlayMode,
    projectWorldToScreen: renderer.projectWorldToScreen,
  };
  const devPanelUpdateData = {
    simState: sim.getState(),
    overlayMode: 'start' as OverlayMode,
    selectedStageId,
    stageFlow: 'normal' as TrailForkMode,
    autoTimerEnabled,
    timeScale,
    campaignLevel: 1,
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
        lastObservedTiltStatus = curTiltStatus;
        if (curTiltStatus === 'no-sensor') {
          writeSavedTiltPref(false);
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

      const simState = sim.getState();
      if (simState.gameOver && overlayMode === 'playing') {
        overlayMode = 'gameover';
        clearIntent();
        input.resetHeldInputs();
        sim.setPaused(true);
        loop.pause();
        wakeLock.release();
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
      if (simState.campaign.active) {
        activeMode = 'campaign';
        activeCampaignLevel = simState.campaign.levelNumber;
      } else if (simState.gameMode !== 'campaign') {
        activeMode = simState.gameMode;
      }
      renderer.sync(simState, alpha, frameDtSec);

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
      uiUpdateData.debugDrawEnabled = debugDrawEnabled;
      uiUpdateData.telemetryVisible = telemetryVisible;
      uiUpdateData.tiltEnabled = input.tiltEnabled;
      uiUpdateData.tiltStatus = input.tiltStatus;
      uiUpdateData.lastInputSource = lastInputSource;
      uiUpdateData.overlayMode = overlayMode;
      ui.update(uiUpdateData, frameDtSec);
      if (devPanel) {
        devPanelUpdateData.simState = simState;
        devPanelUpdateData.overlayMode = overlayMode;
        devPanelUpdateData.selectedStageId = sim.getStartStageId();
        devPanelUpdateData.stageFlow = sim.getForkMode();
        devPanelUpdateData.autoTimerEnabled = autoTimerEnabled;
        devPanelUpdateData.timeScale = timeScale;
        devPanelUpdateData.campaignLevel = simState.campaign.active
          ? simState.campaign.levelNumber
          : activeCampaignLevel;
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
    readSavedTiltPref() &&
    !input.tiltRequiresPermission &&
    input.tiltStatus === 'inactive'
  ) {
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
      input.resetHeldInputs();
      clearIntent();
      wakeLock.release();
      if (overlayMode === 'playing') {
        pauseRun();
      }
    }
  };

  window.addEventListener('resize', handleResize);
  window.addEventListener('blur', handleBlur);
  document.addEventListener('visibilitychange', handleVisibilityChange);

  handleResize();
  loop.start();

  let disposed = false;
  return {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      loop.stop();
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('blur', handleBlur);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      wakeLock.dispose();
      input.detach();
      devPanel?.dispose();
      devPanel = null;
      ui.dispose();
      renderer.dispose();
      sim.dispose();
      eventBus.clear();
    },
  };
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
        msg.textContent =
          'The physics engine failed to load. Please reload the page to try again.';
        msg.style.margin = '0';
        msg.style.fontSize = '15px';
        msg.style.lineHeight = '1.45';

        box.append(title, msg);
        card.appendChild(box);
        hudRootEl.appendChild(card);
      });
  }
}
