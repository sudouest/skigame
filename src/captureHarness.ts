import { DEFAULT_SKIER_ID } from './content/characters';
import { DEFAULT_ENTRY_STAGE_ID } from './content/stages';
import { FIXED_DT, type FixedLoop } from './core/fixedLoop';
import type { InputManager } from './core/input';
import type { ThreeRenderer } from './render/three';
import {
  createMutablePlayerIntent,
  DEFAULT_PACING_EXPERIMENT_MODE,
  type MutablePlayerIntent,
} from './sim/contracts';
import type { SkiSimulation, TrailForkMode } from './sim/skiSimulation';
import type { GameUI, OverlayMode } from './ui';
import type {
  CaptureApplyResult,
  CaptureCameraOverride,
  CaptureScenarioInput,
  CaptureTelemetrySnapshot,
  CaptureWindowController,
} from './captureContract';

export interface CaptureHarnessDeps {
  readonly sim: SkiSimulation;
  readonly renderer: ThreeRenderer;
  readonly input: InputManager;
  readonly loop: FixedLoop;
  readonly ui: GameUI;
  readonly hudRootEl: HTMLElement;
  clearIntent(): void;
  syncPostResetPresentation(): void;
  syncUiForCapture(frameDtSec: number): void;
  setCurrentSeed(seed: number): void;
  setSelectedChapter(level: number): void;
  getOverlayMode(): OverlayMode;
  setOverlayMode(mode: OverlayMode): void;
  setHasPausedRun?(paused: boolean): void;
  setHasSavedRun?(saved: boolean): void;
  setActionsSwapped?(swapped: boolean | undefined): void;
  setCaptureChapterProgress?(
    highestUnlocked: number | null,
    records: Readonly<Record<number, { readonly bestScore: number; readonly bestStars: 1 | 2 | 3 }>> | null,
    playedChapters?: readonly number[] | null,
  ): void;
  setTelemetryVisible(visible: boolean): void;
  setFpsDisplayVisible?(visible: boolean): void;
  setDevPanelForCapture(open: boolean): void | Promise<void>;
  onEnterCaptureMode?(): void;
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
  const cleanups: Array<() => void> = [];
  const docFonts = (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts;
  if (docFonts?.ready) {
    tasks.push(docFonts.ready.catch(() => undefined));
  }
  const imgs = Array.from(document.querySelectorAll('img'));
  for (let i = 0; i < imgs.length; i++) {
    const img = imgs[i]!;
    if (!img.getAttribute('src')) continue;
    if (
      img.loading === 'lazy' &&
      typeof img.getClientRects === 'function' &&
      img.getClientRects().length === 0
    ) {
      continue;
    }
    if (img.loading === 'lazy') {
      img.loading = 'eager';
      img.removeAttribute('loading');
    }
    if (!img.complete || img.naturalWidth === 0) {
      tasks.push(
        new Promise<void>((resolve) => {
          const cleanup = (): void => {
            img.removeEventListener('load', done);
            img.removeEventListener('error', done);
          };
          const done = (): void => {
            cleanup();
            if (typeof img.decode === 'function') {
              void img.decode().catch(() => undefined).finally(resolve);
            } else {
              resolve();
            }
          };
          cleanups.push(cleanup);
          img.addEventListener('load', done);
          img.addEventListener('error', done);
        }),
      );
    } else if (typeof img.decode === 'function') {
      tasks.push(img.decode().catch(() => undefined));
    }
  }
  if (tasks.length > 0) {
    let timerId: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        Promise.all(tasks),
        new Promise<void>((resolve) => {
          timerId = setTimeout(() => {
            timerId = null;
            resolve();
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timerId !== null) clearTimeout(timerId);
      for (let i = 0; i < cleanups.length; i++) {
        cleanups[i]!();
      }
    }
  }
}

export function installCaptureHarness(deps: CaptureHarnessDeps): () => void {
  if (typeof window === 'undefined') {
    return () => undefined;
  }

  const { sim, renderer, input, loop, ui, hudRootEl } = deps;
  const captureStepIntent: MutablePlayerIntent = createMutablePlayerIntent();
  let activeCameraOverride: CaptureCameraOverride | null = null;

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
    let originX: number;
    let originY: number;
    let originZ: number;
    let yawRad: number;
    const decks = sim.getState().entities.decks;
    if (activeCameraOverride.mode === 'deck-relative' && decks.count > 0) {
      originX = decks.posX[0]!;
      originY = decks.posY[0]!;
      originZ = decks.posZ[0]!;
      yawRad = decks.yawRad[0]!;
    } else {
      const sk = sim.getState().currSkier;
      originX = sk.posX;
      originY = sk.posY;
      originZ = sk.posZ;
      yawRad = sk.headingRad;
    }
    const cosH = Math.cos(yawRad);
    const sinH = Math.sin(yawRad);
    const posX =
      originX + activeCameraOverride.offsetX * cosH + activeCameraOverride.offsetZ * sinH;
    const posY = originY + activeCameraOverride.offsetY;
    const posZ =
      originZ - activeCameraOverride.offsetX * sinH + activeCameraOverride.offsetZ * cosH;
    const lookAtX =
      originX +
      activeCameraOverride.lookAtOffsetX * cosH +
      activeCameraOverride.lookAtOffsetZ * sinH;
    const lookAtY = originY + activeCameraOverride.lookAtOffsetY;
    const lookAtZ =
      originZ -
      activeCameraOverride.lookAtOffsetX * sinH +
      activeCameraOverride.lookAtOffsetZ * cosH;
    renderer.setCameraOverride(posX, posY, posZ, lookAtX, lookAtY, lookAtZ, activeCameraOverride.fovDeg);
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
      overlayMode: deps.getOverlayMode(),
      drawCalls: stats.drawCalls,
      triangles: stats.triangles,
      activeChunks: stats.activeChunks,
      queuedChunks: stats.queuedChunks,
      assetReady: renderer.isAssetReady(),
    };
  };

  const stepTicksAndSync = (count: number, syncBudget: number): void => {
    for (let k = 0; k < count; k++) {
      sim.savePreviousPoses();
      sim.step(FIXED_DT, captureStepIntent);
      applyActiveCameraOverride();
      renderer.sync(sim.getState(), 1, FIXED_DT, syncBudget, false);
    }
  };

  const captureController: CaptureWindowController = {
    ready: true,
    setViewport(width: number, height: number): void {
      renderer.resize(width, height);
      input.setViewportSize(width, height);
      ui.setViewportSize(width, height);
    },
    async applyScenario(spec: CaptureScenarioInput): Promise<CaptureApplyResult> {
      deps.onEnterCaptureMode?.();
      loop.stop();
      loop.setTimeScale(0);
      loop.pause();
      loop.resetAccumulator();
      input.resetAll();
      deps.clearIntent();
      resetCaptureStepIntent();
      activeCameraOverride = spec.camera ?? null;
      renderer.clearCameraOverride();

      const wantDevPanel = Boolean(spec.devPanelOpen);
      await deps.setDevPanelForCapture(wantDevPanel);
      hudRootEl.style.display = spec.hideHud && !wantDevPanel ? 'none' : '';

      const seed = spec.seed ?? 1337;
      deps.setCurrentSeed(seed);
      const gameMode = spec.gameMode ?? 'campaign';
      const skierId = spec.skierId ?? DEFAULT_SKIER_ID;
      const startStageId = spec.startStageId ?? DEFAULT_ENTRY_STAGE_ID;
      const forkMode: TrailForkMode =
        spec.forkMode ?? (gameMode !== 'campaign' && spec.startStageId ? 'lock' : 'normal');
      const hasPushOff = Boolean(spec.warmupSteps?.some((step) => step.pushOff));

      const pacingMode = spec.pacingMode ?? DEFAULT_PACING_EXPERIMENT_MODE;

      if (gameMode === 'campaign') {
        const level = spec.campaignLevel ?? 1;
        deps.setSelectedChapter(level);
        sim.reset(seed, skierId, { gameMode: 'campaign', campaignLevel: level, forkMode, pacingMode });
      } else {
        sim.reset(seed, skierId, {
          gameMode,
          startStageId,
          forkMode,
          pacingMode,
          progressiveDifficulty: false,
          startStationary: true,
          terrainExperiment: spec.terrainExperiment ?? null,
        });
      }
      deps.syncPostResetPresentation();

      const applyAtmosphereAndFlags = (): void => {
        sim.setAutoTimerEnabled(false);
        sim.setBlizzardEnabled(Boolean(spec.blizzardEnabled));
        sim.syncWeatherImmediateForQA();
        if (spec.clockElapsedRatio !== undefined) {
          sim.setClockElapsedRatioForQA(spec.clockElapsedRatio);
        }
        sim.setDebugDrawEnabled(Boolean(spec.debugDraw));
        deps.setTelemetryVisible(Boolean(spec.telemetryVisible));
        deps.setFpsDisplayVisible?.(Boolean(spec.fpsDisplayVisible));
      };
      applyAtmosphereAndFlags();

      if (spec.showContinueBanner) {
        const cp = sim.getLatestCheckpoint();
        if (cp) {
          sim.restoreFromCheckpoint(cp, { showContinueBanner: true });
          deps.syncPostResetPresentation();
          applyAtmosphereAndFlags();
        }
      }

      let seekFound: boolean | null = null;
      if (spec.jumpToGoalStage) {
        if (!sim.getState().campaign.active) {
          sim.startCampaignLevel(spec.campaignLevel ?? 1, 'qa');
        }
        seekFound = sim.jumpToGoalStageForQA();
        deps.syncPostResetPresentation();
        applyAtmosphereAndFlags();
      } else if (spec.seekFeature) {
        seekFound = sim.seekFeatureForQA(spec.seekFeature, spec.targetDistanceOffsetM, {
          stationary: !hasPushOff && !spec.strip,
        });
        deps.syncPostResetPresentation();
        applyAtmosphereAndFlags();
      }

      if (spec.levelScore !== undefined) {
        sim.setLevelScoreForQA(spec.levelScore, spec.deliveredCount);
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
        stepTicksAndSync(5, 1);
      }
      if (spec.triggerWipeout) {
        sim.setPaused(false);
        sim.triggerWipeoutForQA();
        resetCaptureStepIntent();
        stepTicksAndSync(12, 1);
      }

      const targetOverlay: OverlayMode = spec.overlayMode ?? 'playing';
      deps.setOverlayMode(targetOverlay);
      deps.setHasPausedRun?.(Boolean(spec.hasPausedRun));
      deps.setHasSavedRun?.(Boolean(spec.hasSavedRun));
      deps.setActionsSwapped?.(spec.actionsSwapped);
      deps.setCaptureChapterProgress?.(
        spec.highestUnlockedChapter ?? null,
        spec.chapterRecords ?? null,
        spec.playedChapters ?? null,
      );
      sim.setPaused(targetOverlay !== 'playing');
      while (ui.dismissSubpageIfOpen()) {
        // Dismiss any open Help / Settings modal from prior scenario
      }
      ui.resetRunState();
      const uiAdvance =
        spec.uiAdvanceSec !== undefined && Number.isFinite(spec.uiAdvanceSec) && spec.uiAdvanceSec > 0
          ? spec.uiAdvanceSec
          : 0;
      deps.syncUiForCapture(uiAdvance);

      if (spec.subpage === 'help') {
        const btn = hudRootEl.querySelector('.sg-help-btn') as HTMLButtonElement | null;
        btn?.click();
        deps.syncUiForCapture(0);
      } else if (spec.subpage === 'settings') {
        const btn = hudRootEl.querySelector('.sg-btn-settings') as HTMLButtonElement | null;
        btn?.click();
        deps.syncUiForCapture(0);
      }

      applyActiveCameraOverride();
      await waitForFontsAndImages(2500);
      const flush = renderer.flushStreaming(sim.getState(), 140);
      deps.syncUiForCapture(0);
      await nextAnimationFrame();

      return {
        ok: true,
        seekFound,
        flushSteps: flush.steps,
        telemetry: readCaptureTelemetry(),
      };
    },
    async stepStripFrame(ticks: number, steer = 0, brake = false): Promise<CaptureApplyResult> {
      const count = Math.max(0, Math.floor(Number.isFinite(ticks) ? ticks : 0));
      const wasPaused = sim.getState().paused;
      sim.setPaused(false);
      captureStepIntent.steer = steer;
      captureStepIntent.pointerSteerDelta = 0;
      captureStepIntent.brake = Boolean(brake);
      captureStepIntent.brakeAmount = brake ? 1.0 : undefined;
      captureStepIntent.pushOff = false;
      captureStepIntent.pushOffDir = 0;
      captureStepIntent.pushOffPower = 0.75;
      stepTicksAndSync(count, 4);
      sim.setPaused(wasPaused);
      applyActiveCameraOverride();
      const flush = renderer.flushStreaming(sim.getState(), 40);
      deps.syncUiForCapture(count * FIXED_DT);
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

  const captureWin = window as Window & { __SKIGAME_CAPTURE__?: CaptureWindowController };
  captureWin.__SKIGAME_CAPTURE__ = captureController;

  return () => {
    delete captureWin.__SKIGAME_CAPTURE__;
  };
}
