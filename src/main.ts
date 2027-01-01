/// <reference types="vite/client" />
import joltWasmUrl from 'jolt-physics/jolt-physics.wasm.wasm?url';
import { readSavedAudioMutedPref, writeSavedAudioMutedPref } from './audio/audioPref';
import { PUSH_OFF_TUNING } from './content/campaignLevels';
import { getSkierDef } from './content/characters';
import { EventBus } from './core/eventBus';
import { InputManager } from './core/input';
import { ScreenWakeLock } from './core/screenWakeLock';
import type {
  GameRuntimeMountOptions,
  MutableGameUICallbackBridge,
  PendingStartAction,
  SkiGameAppHandle,
} from './gameRuntime';
import type { SimEventMap } from './sim/contracts';
import type { JoltRuntime } from './sim/physics/joltRuntime';
import {
  AutoTiltController,
  GameUI,
  detectDeviceInputCapabilities,
  hasAnyQaBootQueryParam,
  isChapterUnlocked,
  markChapterPlayed,
  peekSavedRunSummary,
  playedChaptersToMask,
  readCampaignProgress,
  readHasDeliveredGift,
  readLastPlayedSkierId,
  readSavedDevModePref,
  readSavedSteeringPref,
  resolveDevModeEnabled,
  writeLastPlayedSkierId,
  writeSavedDevModePref,
  writeSavedSteeringPref,
  type BookOpenSource,
  type GameUICallbacks,
  type GameUIMenuShellData,
  type MenuLoadingAction,
  type SavedSteeringPref,
} from './ui';

export type { CaptureWindowController } from './captureContract';
export type { SkiGameAppHandle } from './gameRuntime';

export interface GameRuntimeModuleLike {
  bootPhysicsRuntime(
    precompiledModule?: Promise<WebAssembly.Module> | WebAssembly.Module,
  ): Promise<JoltRuntime>;
  mountGameRuntime(options: GameRuntimeMountOptions): SkiGameAppHandle;
}

export interface BootShellOptions {
  readonly search?: string;
  readonly isDevBuild?: boolean;
  readonly coverWaitTimeoutMs?: number;
  readonly loadRuntimeModule?: () => Promise<GameRuntimeModuleLike>;
  readonly prefetchWasm?: (
    url: string,
    priority: 'high' | 'low',
  ) => Promise<WebAssembly.Module>;
}

const DEFAULT_COVER_WAIT_TIMEOUT_MS = 600;

function hasCaptureQueryParam(search: string): boolean {
  if (!search) return false;
  const query = search.startsWith('?') ? search.slice(1) : search;
  return new URLSearchParams(query).get('capture') === '1';
}

export async function prefetchAndCompileJoltWasm(
  url: string,
  priority: 'high' | 'low',
): Promise<WebAssembly.Module> {
  const resp = await fetch(url, {
    credentials: 'same-origin',
    priority,
  } as RequestInit);
  if (!resp.ok) {
    throw new Error(`Failed to fetch physics WASM (${resp.status})`);
  }
  const contentType = resp.headers?.get('content-type') ?? '';
  if (
    typeof WebAssembly.compileStreaming === 'function' &&
    contentType.includes('application/wasm')
  ) {
    return WebAssembly.compileStreaming(resp);
  }
  return WebAssembly.compile(await resp.arrayBuffer());
}

function createCallbackBridge(initialTarget: GameUICallbacks): MutableGameUICallbackBridge {
  let target = initialTarget;
  const callbacks: GameUICallbacks = {
    onOpenBook: (source) => target.onOpenBook?.(source),
    onCloseBook: () => target.onCloseBook?.(),
    onSelectChapter: (levelNumber) => target.onSelectChapter?.(levelNumber),
    onStart: (chapterNumber) => target.onStart(chapterNumber),
    onStartEndless: () => target.onStartEndless?.(),
    onResume: () => target.onResume(),
    onContinueSavedRun: () => target.onContinueSavedRun?.(),
    onRestart: () => target.onRestart(),
    onReturnToMenu: () => target.onReturnToMenu?.(),
    onSelectSkier: (skierId) => target.onSelectSkier(skierId),
    onTogglePause: () => target.onTogglePause(),
    onToggleMute: () => target.onToggleMute?.(),
    onToggleBlizzard: () => target.onToggleBlizzard(),
    onToggleDebugDraw: () => target.onToggleDebugDraw(),
    onToggleTelemetry: () => target.onToggleTelemetry(),
    onSetTiltEnabled: (enabled) => target.onSetTiltEnabled(enabled),
    onScrubClockRatio: (ratio) => target.onScrubClockRatio?.(ratio),
    onToggleDevMode: () => target.onToggleDevMode?.(),
  };
  return {
    callbacks,
    setTarget(nextTarget: GameUICallbacks): void {
      target = nextTarget;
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

/**
 * Mounts the lightweight Storybook Cover & Open Book menu shell immediately, then
 * dynamically imports `gameRuntime` (Three.js, simulation, audio, Jolt glue) and streams
 * `jolt-physics.wasm` in the background while keeping Cover/Book/Settings fully interactive.
 */
export function bootSkiGameShell(
  viewportEl: HTMLElement,
  hudRootEl: HTMLElement,
  options: BootShellOptions = {},
): SkiGameAppHandle {
  const isDevBuild =
    options.isDevBuild ?? Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
  const windowSearch =
    options.search ?? (typeof window !== 'undefined' ? window.location.search : '');
  const captureEnabled = isDevBuild || hasCaptureQueryParam(windowSearch);
  const eagerBoot = captureEnabled || hasAnyQaBootQueryParam(windowSearch);
  const coverWaitTimeoutMs = options.coverWaitTimeoutMs ?? DEFAULT_COVER_WAIT_TIMEOUT_MS;
  const loadRuntimeModule =
    options.loadRuntimeModule ?? (() => import('./gameRuntime') as Promise<GameRuntimeModuleLike>);
  const prefetchWasm = options.prefetchWasm ?? prefetchAndCompileJoltWasm;

  let devModeEnabled = resolveDevModeEnabled(
    isDevBuild,
    windowSearch,
    readSavedDevModePref(),
  );

  const eventBus = new EventBus<SimEventMap>();
  const input = new InputManager({
    dragSensitivity: 1.0,
    maxSwipeConeRad: PUSH_OFF_TUNING.maxLaunchAngleRad,
    nowMs: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  });
  const wakeLock = new ScreenWakeLock({
    navigator: typeof navigator !== 'undefined' ? navigator : null,
    document: typeof document !== 'undefined' ? document : null,
  });

  const initialCampaignProgress = readCampaignProgress();
  const highestUnlockedChapter = initialCampaignProgress.highestUnlockedLevel;
  const chapterRecords = initialCampaignProgress.chapters;
  const chapterRecordsVersion = 0;
  const initialHasDeliveredGift =
    readHasDeliveredGift() || Object.keys(chapterRecords).length > 0;

  const initialSavedRunSummary = peekSavedRunSummary(
    undefined,
    highestUnlockedChapter,
    devModeEnabled,
  );
  let playedChapters: readonly number[] = initialCampaignProgress.playedChapters;
  if (
    initialSavedRunSummary &&
    initialSavedRunSummary.campaignActive &&
    initialSavedRunSummary.hasProgressed
  ) {
    playedChapters = markChapterPlayed(
      playedChapters,
      initialSavedRunSummary.levelNumber,
    ).playedChapters;
  }
  const playedChaptersMask = playedChaptersToMask(playedChapters, chapterRecords);
  const hasResumableSavedRun = initialSavedRunSummary !== null;
  let selectedChapter =
    initialSavedRunSummary && initialSavedRunSummary.campaignActive
      ? initialSavedRunSummary.levelNumber
      : highestUnlockedChapter;
  let selectedSkierId =
    initialSavedRunSummary && getSkierDef(initialSavedRunSummary.skierId)?.selectable
      ? initialSavedRunSummary.skierId
      : readLastPlayedSkierId();

  let overlayMode: 'cover' | 'start' = 'cover';
  let audioMuted = readSavedAudioMutedPref();
  const steeringPrefRef: { value: SavedSteeringPref } = { value: readSavedSteeringPref() };
  let pendingAction: PendingStartAction = null;
  let loadingAction: MenuLoadingAction = null;
  let disposed = false;
  let handedOff = false;
  let bootStarted = false;
  let runtimeHandle: SkiGameAppHandle | null = null;
  let bootedRuntime: JoltRuntime | null = null;
  let prewarmedAudioContext: AudioContext | null = null;
  let gestureListenersBound = false;
  let coverWaitTimerId: ReturnType<typeof setTimeout> | null = null;
  let coverWaitRafId: number | null = null;
  let cleanupCoverImgListeners: (() => void) | null = null;

  const capabilities = detectDeviceInputCapabilities();
  const autoTilt = new AutoTiltController({
    capabilities,
    getSavedPref: () => steeringPrefRef.value,
    onPersistStandard: () => {
      steeringPrefRef.value = 'standard';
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

  const shellUiData = {
    overlayMode: 'cover' as 'cover' | 'start',
    muted: audioMuted,
    tiltEnabled: false,
    tiltStatus: input.tiltStatus,
    hasSavedRun: hasResumableSavedRun,
    selectedChapter,
    selectedSkierId,
    highestUnlockedChapter,
    allChaptersUnlocked: true,
    chapterRecords,
    chapterRecordsVersion,
    playedChaptersMask,
    loadingAction: null as MenuLoadingAction,
  };

  let ui!: GameUI;

  const syncShellUi = (): void => {
    if (disposed || handedOff) return;
    shellUiData.overlayMode = overlayMode;
    shellUiData.muted = audioMuted;
    shellUiData.tiltEnabled = input.tiltEnabled;
    shellUiData.tiltStatus = input.tiltStatus;
    shellUiData.selectedChapter = selectedChapter;
    shellUiData.selectedSkierId = selectedSkierId;
    shellUiData.loadingAction = loadingAction;
    ui.updateMenuShell(shellUiData as GameUIMenuShellData);
  };

  const prewarmAudioOnGesture = (): void => {
    if (disposed || handedOff || captureEnabled || prewarmedAudioContext) return;
    if (typeof window === 'undefined') return;
    const win = window as unknown as {
      AudioContext?: new () => AudioContext;
      webkitAudioContext?: new () => AudioContext;
    };
    const Ctor = win.AudioContext ?? win.webkitAudioContext;
    if (typeof Ctor !== 'function') return;
    try {
      const ctx = new Ctor();
      const silentBuf = ctx.createBuffer(1, 1, ctx.sampleRate || 44100);
      const unlockSrc = ctx.createBufferSource();
      unlockSrc.buffer = silentBuf;
      unlockSrc.loop = false;
      unlockSrc.connect(ctx.destination);
      unlockSrc.start(0);
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      prewarmedAudioContext = ctx;
    } catch {
      // Ignore AudioContext creation failures; AudioEngine retries on next gesture.
    }
  };

  const removeShellGestureListeners = (): void => {
    if (!gestureListenersBound || typeof window === 'undefined') return;
    gestureListenersBound = false;
    window.removeEventListener('pointerdown', prewarmAudioOnGesture);
    window.removeEventListener('touchend', prewarmAudioOnGesture);
    window.removeEventListener('keydown', prewarmAudioOnGesture);
  };

  const handleShellResize = (): void => {
    if (disposed || handedOff) return;
    const w =
      viewportEl.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280);
    const h =
      viewportEl.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 720);
    input.setViewportSize(w, h);
    ui.setViewportSize(w, h);
  };

  const cancelCoverWait = (): void => {
    if (coverWaitTimerId !== null) {
      clearTimeout(coverWaitTimerId);
      coverWaitTimerId = null;
    }
    if (coverWaitRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(coverWaitRafId);
      coverWaitRafId = null;
    }
    cleanupCoverImgListeners?.();
    cleanupCoverImgListeners = null;
  };

  const queuePendingAction = (
    action: Exclude<PendingStartAction, null>,
    uiLoading: Exclude<MenuLoadingAction, null>,
  ): void => {
    if (disposed || handedOff || loadingAction !== null) return;
    prewarmAudioOnGesture();
    if (!captureEnabled) {
      writeLastPlayedSkierId(selectedSkierId);
    }
    pendingAction = action;
    loadingAction = uiLoading;
    syncShellUi();
    startBackgroundBoot(true);
  };

  const shellCallbacks: GameUICallbacks = {
    onOpenBook: (source: BookOpenSource = 'pointer') => {
      if (overlayMode !== 'cover') return;
      prewarmAudioOnGesture();
      overlayMode = 'start';
      autoTilt.attemptOnOpenBook(source);
      syncShellUi();
    },
    onCloseBook: () => {
      if (overlayMode !== 'start') return;
      overlayMode = 'cover';
      syncShellUi();
    },
    onSelectChapter: (levelNumber: number) => {
      if (isChapterUnlocked(levelNumber, highestUnlockedChapter, devModeEnabled)) {
        selectedChapter = levelNumber;
        syncShellUi();
      }
    },
    onStart: (chapterNumber?: number) => {
      const requested =
        typeof chapterNumber === 'number' && Number.isFinite(chapterNumber)
          ? Math.floor(chapterNumber)
          : selectedChapter;
      const targetLevel = isChapterUnlocked(requested, highestUnlockedChapter, devModeEnabled)
        ? requested
        : 1;
      selectedChapter = targetLevel;
      queuePendingAction({ kind: 'start', chapter: targetLevel }, 'start');
    },
    onStartEndless: () => {
      queuePendingAction({ kind: 'endless' }, 'endless');
    },
    onResume: () => {
      // No active paused run before runtime mounts.
    },
    onContinueSavedRun: () => {
      if (!hasResumableSavedRun) return;
      queuePendingAction({ kind: 'continue' }, 'continue');
    },
    onRestart: () => {
      queuePendingAction({ kind: 'start', chapter: 1 }, 'start');
    },
    onReturnToMenu: () => {
      overlayMode = 'start';
      syncShellUi();
    },
    onSelectSkier: (skierId: string) => {
      selectedSkierId = skierId;
      syncShellUi();
    },
    onTogglePause: () => {
      // No active run before runtime mounts.
    },
    onToggleMute: () => {
      if (captureEnabled) return;
      prewarmAudioOnGesture();
      audioMuted = !audioMuted;
      writeSavedAudioMutedPref(audioMuted);
      syncShellUi();
    },
    onToggleBlizzard: () => {},
    onToggleDebugDraw: () => {},
    onToggleTelemetry: () => {},
    onSetTiltEnabled: (enabled: boolean) => {
      autoTilt.markAttempted();
      autoTilt.cancelAutoTilt();
      if (enabled) {
        // Invoke enableTilt() synchronously inside the UI click handler for iOS gesture activation
        void input.enableTilt().then((status) => {
          if (disposed || handedOff) return;
          if (status === 'waiting' || status === 'active') {
            steeringPrefRef.value = 'tilt';
            writeSavedSteeringPref('tilt');
          } else if (status === 'denied' || status === 'insecure' || status === 'unsupported') {
            steeringPrefRef.value = 'standard';
            writeSavedSteeringPref('standard');
          }
          syncShellUi();
        });
      } else {
        input.disableTilt();
        steeringPrefRef.value = 'standard';
        writeSavedSteeringPref('standard');
      }
      syncShellUi();
    },
    onToggleDevMode: () => {
      devModeEnabled = !devModeEnabled;
      writeSavedDevModePref(devModeEnabled);
      ui.showToast(devModeEnabled ? 'QA mode enabled' : 'QA mode disabled');
    },
  };

  const callbackBridge = createCallbackBridge(shellCallbacks);
  ui = new GameUI(hudRootEl, eventBus, callbackBridge.callbacks, capabilities);
  ui.setHasDeliveredGift(initialHasDeliveredGift);

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', handleShellResize);
    gestureListenersBound = true;
    window.addEventListener('pointerdown', prewarmAudioOnGesture, { passive: true });
    window.addEventListener('touchend', prewarmAudioOnGesture, { passive: true });
    window.addEventListener('keydown', prewarmAudioOnGesture, { passive: true });
    input.attach(window, viewportEl);
  }
  if (
    steeringPrefRef.value === 'tilt' &&
    !input.tiltRequiresPermission &&
    input.tiltStatus === 'inactive'
  ) {
    autoTilt.markAttempted();
    void input.enableTilt().then(() => {
      syncShellUi();
    });
  }

  handleShellResize();
  syncShellUi();

  const startBackgroundBoot = (eager: boolean): void => {
    if (bootStarted || disposed) return;
    bootStarted = true;
    cancelCoverWait();

    const priority: 'high' | 'low' = eager ? 'high' : 'low';
    const wasmPromise = prefetchWasm(joltWasmUrl, priority);
    // Attach a no-op rejection handler immediately so if runtimeMod fails first,
    // an independent WASM fetch failure does not emit an unhandledrejection warning.
    wasmPromise.catch(() => {});

    const runtimePromise = loadRuntimeModule();

    void runtimePromise
      .then(async (runtimeMod) => {
        const physicsRuntime = await runtimeMod.bootPhysicsRuntime(wasmPromise);
        if (disposed) {
          physicsRuntime.dispose();
          return;
        }
        handedOff = true;
        bootedRuntime = physicsRuntime;
        removeShellGestureListeners();
        if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
          window.removeEventListener('resize', handleShellResize);
        }
        const ctxToHandoff = prewarmedAudioContext;
        prewarmedAudioContext = null;
        runtimeHandle = runtimeMod.mountGameRuntime({
          viewportEl,
          hudRootEl,
          physicsRuntime,
          shell: {
            eventBus,
            input,
            wakeLock,
            autoTilt,
            ui,
            capabilities,
            callbackBridge,
            steeringPrefRef,
            overlayMode,
            selectedChapter,
            selectedSkierId,
            highestUnlockedChapter,
            chapterRecords,
            chapterRecordsVersion,
            playedChapters,
            hasDeliveredGift: initialHasDeliveredGift,
            audioMuted,
            devModeEnabled,
            pendingAction,
            prewarmedAudioContext: ctxToHandoff,
          },
        });
      })
      .catch((err) => {
        if (disposed) return;
        pendingAction = null;
        loadingAction = null;
        syncShellUi();
        console.error('Failed to initialize game runtime:', err);
        renderBootErrorCard(hudRootEl);
      });
  };

  if (eagerBoot) {
    startBackgroundBoot(true);
  } else {
    const startAfterPaint = (): void => {
      if (disposed || bootStarted) return;
      startBackgroundBoot(false);
    };

    coverWaitTimerId = setTimeout(() => {
      coverWaitTimerId = null;
      startAfterPaint();
    }, coverWaitTimeoutMs);

    const queryImg =
      typeof hudRootEl.querySelector === 'function'
        ? (hudRootEl.querySelector('.sg-cover-art-img') as HTMLImageElement | null)
        : null;
    if (queryImg) {
      const waitOneFrameThenBoot = (): void => {
        if (disposed || bootStarted) return;
        if (typeof requestAnimationFrame === 'function') {
          coverWaitRafId = requestAnimationFrame(() => {
            coverWaitRafId = null;
            startAfterPaint();
          });
        } else {
          startAfterPaint();
        }
      };
      if (queryImg.complete) {
        waitOneFrameThenBoot();
      } else {
        const onSettled = (): void => {
          cleanupCoverImgListeners?.();
          cleanupCoverImgListeners = null;
          waitOneFrameThenBoot();
        };
        queryImg.addEventListener('load', onSettled);
        queryImg.addEventListener('error', onSettled);
        cleanupCoverImgListeners = () => {
          queryImg.removeEventListener('load', onSettled);
          queryImg.removeEventListener('error', onSettled);
        };
      }
    }
  }

  return {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      cancelCoverWait();
      removeShellGestureListeners();
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', handleShellResize);
      }
      if (handedOff) {
        runtimeHandle?.dispose();
        runtimeHandle = null;
        bootedRuntime?.dispose();
        bootedRuntime = null;
        return;
      }
      if (prewarmedAudioContext) {
        const ctx = prewarmedAudioContext;
        prewarmedAudioContext = null;
        void ctx.close?.().catch(() => {});
      }
      wakeLock.dispose();
      autoTilt.dispose();
      input.detach();
      ui.dispose();
      eventBus.clear();
    },
  };
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const viewportEl = document.getElementById('viewport');
  const hudRootEl = document.getElementById('hud-root');
  if (viewportEl && hudRootEl) {
    const appHandle = bootSkiGameShell(viewportEl, hudRootEl);
    window.addEventListener(
      'pagehide',
      () => {
        appHandle.dispose();
      },
      { once: true },
    );
  }
}
