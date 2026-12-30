import type { PacingExperimentMode, TerrainExperimentSpec } from './content/types';

export type CaptureGroup =
  | 'weather'
  | 'biomes'
  | 'action'
  | 'characters'
  | 'gates'
  | 'landmarks'
  | 'tod'
  | 'vfx'
  | 'ui'
  | 'terrain'
  | 'bridges';

export type CaptureViewportId =
  | 'desktop'
  | 'portrait'
  | 'compact-portrait'
  | 'short-landscape';

export type CaptureStageId =
  | 'powder-bowl'
  | 'sunny-blue'
  | 'granite-gorge'
  | 'icy-black'
  | 'blizzard-ridge';

export type CaptureSeekFeature =
  | 'ramp'
  | 'fork'
  | 'divider'
  | 'delivery'
  | 'slalom'
  | 'bear'
  | 'ice'
  | 'powder'
  | 'chapter-gate'
  | 'terrain-feature'
  | 'speed-patch'
  | 'present';

export type CaptureWhiteoutPhase = 'closing' | 'hold' | 'opening-dawn' | 'opening-late';
export type CaptureForkMode = 'normal' | 'lock' | 'tour';
export type CaptureOverlayMode = 'cover' | 'start' | 'playing' | 'paused' | 'gameover';

export interface CaptureCameraOverride {
  readonly mode: 'skier-relative' | 'world' | 'deck-relative';
  readonly offsetX: number;
  readonly offsetY: number;
  readonly offsetZ: number;
  readonly lookAtOffsetX: number;
  readonly lookAtOffsetY: number;
  readonly lookAtOffsetZ: number;
  readonly fovDeg?: number;
}

export interface CaptureStepInput {
  readonly ticks: number;
  readonly steer?: number;
  readonly brake?: boolean;
  readonly pushOff?: boolean;
}

export interface CaptureStripSpec {
  readonly frames: number;
  readonly stepTicksBetweenFrames: number;
  readonly steer?: number;
  readonly brake?: boolean;
}

export interface CaptureScenarioInput {
  readonly id?: string;
  readonly seed?: number;
  readonly gameMode?: 'campaign' | 'endless' | 'sunset';
  readonly campaignLevel?: number;
  readonly startStageId?: string;
  readonly forkMode?: CaptureForkMode;
  readonly pacingMode?: PacingExperimentMode;
  readonly skierId?: string;
  readonly overlayMode?: CaptureOverlayMode;
  readonly hasPausedRun?: boolean;
  readonly hasSavedRun?: boolean;
  readonly actionsSwapped?: boolean;
  readonly highestUnlockedChapter?: number;
  readonly chapterRecords?: Readonly<
    Record<number, { readonly bestScore: number; readonly bestStars: 1 | 2 | 3 }>
  >;
  readonly playedChapters?: readonly number[];
  readonly showContinueBanner?: boolean;
  readonly subpage?: 'none' | 'help' | 'settings';
  readonly devPanelOpen?: boolean;
  readonly debugDraw?: boolean;
  readonly telemetryVisible?: boolean;
  readonly fpsDisplayVisible?: boolean;
  readonly clockElapsedRatio?: number;
  readonly blizzardEnabled?: boolean;
  readonly hideHud?: boolean;
  readonly jumpToGoalStage?: boolean;
  readonly levelScore?: number;
  readonly deliveredCount?: number;
  readonly uiAdvanceSec?: number;
  readonly seekFeature?: CaptureSeekFeature;
  readonly targetDistanceOffsetM?: number;
  readonly carriedPresentsCount?: number;
  readonly goldenGlowSec?: number;
  readonly triggerStumble?: boolean;
  readonly triggerWipeout?: boolean;
  readonly triggerWhiteoutPhase?: CaptureWhiteoutPhase;
  readonly warmupSteps?: readonly CaptureStepInput[];
  readonly strip?: CaptureStripSpec;
  readonly camera?: CaptureCameraOverride;
  readonly terrainExperiment?: TerrainExperimentSpec;
}

export interface CaptureScenarioSpec extends CaptureScenarioInput {
  readonly id: string;
  readonly group: CaptureGroup;
  readonly title: string;
  readonly description: string;
  readonly viewports?: readonly CaptureViewportId[];
  readonly startStageId?: CaptureStageId;
}

export interface CaptureTelemetrySnapshot {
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

export interface CaptureApplyResult {
  readonly ok: boolean;
  readonly seekFound: boolean | null;
  readonly flushSteps: number;
  readonly telemetry: CaptureTelemetrySnapshot;
}

export interface CaptureControllerApi {
  readonly ready: boolean;
  setViewport(width: number, height: number): void;
  applyScenario(spec: CaptureScenarioInput): Promise<CaptureApplyResult>;
  stepStripFrame(ticks: number, steer?: number, brake?: boolean): Promise<CaptureApplyResult>;
  getTelemetry(): CaptureTelemetrySnapshot;
}

export type CaptureWindowController = CaptureControllerApi;
