export type CaptureGroup =
  | 'weather'
  | 'biomes'
  | 'action'
  | 'characters'
  | 'gates'
  | 'landmarks'
  | 'tod'
  | 'vfx'
  | 'ui';

export const CAPTURE_GROUPS: readonly CaptureGroup[] = [
  'weather',
  'biomes',
  'action',
  'characters',
  'gates',
  'landmarks',
  'tod',
  'vfx',
  'ui',
] as const;

export type CaptureViewportId =
  | 'desktop'
  | 'portrait'
  | 'compact-portrait'
  | 'short-landscape';

export interface CaptureViewportPreset {
  readonly id: CaptureViewportId;
  readonly width: number;
  readonly height: number;
  readonly deviceScaleFactor: number;
  readonly mobile: boolean;
}

export const CAPTURE_VIEWPORT_IDS: readonly CaptureViewportId[] = [
  'desktop',
  'portrait',
  'compact-portrait',
  'short-landscape',
] as const;

export const CAPTURE_VIEWPORTS: Readonly<Record<CaptureViewportId, CaptureViewportPreset>> = {
  desktop: {
    id: 'desktop',
    width: 1280,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false,
  },
  portrait: {
    id: 'portrait',
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  },
  'compact-portrait': {
    id: 'compact-portrait',
    width: 360,
    height: 640,
    deviceScaleFactor: 2,
    mobile: true,
  },
  'short-landscape': {
    id: 'short-landscape',
    width: 844,
    height: 390,
    deviceScaleFactor: 2,
    mobile: true,
  },
};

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
  | 'chapter-gate';

export type CaptureWhiteoutPhase = 'closing' | 'hold' | 'opening-dawn' | 'opening-late';

export interface CaptureCameraOverride {
  readonly mode: 'skier-relative' | 'world';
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

export interface CaptureScenarioSpec {
  readonly id: string;
  readonly group: CaptureGroup;
  readonly title: string;
  readonly description: string;
  readonly viewports?: readonly CaptureViewportId[];
  readonly seed?: number;
  readonly gameMode?: 'campaign' | 'endless' | 'sunset';
  readonly campaignLevel?: number;
  readonly startStageId?: CaptureStageId;
  readonly forkMode?: 'normal' | 'lock' | 'tour';
  readonly skierId?: string;
  readonly overlayMode?: 'cover' | 'start' | 'playing' | 'paused' | 'gameover';
  readonly subpage?: 'none' | 'help' | 'settings';
  readonly devPanelOpen?: boolean;
  readonly debugDraw?: boolean;
  readonly telemetryVisible?: boolean;
  readonly clockElapsedRatio?: number;
  readonly blizzardEnabled?: boolean;
  readonly hideHud?: boolean;
  readonly jumpToGoalStage?: boolean;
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
  applyScenario(spec: CaptureScenarioSpec): Promise<CaptureApplyResult>;
  stepStripFrame(ticks: number, steer?: number, brake?: boolean): Promise<CaptureApplyResult>;
  getTelemetry(): CaptureTelemetrySnapshot;
}

export interface CaptureManifestEntry {
  readonly id: string;
  readonly group: CaptureGroup;
  readonly title: string;
  readonly description: string;
  readonly viewport: CaptureViewportId;
  readonly width: number;
  readonly height: number;
  readonly deviceScaleFactor: number;
  readonly isStrip: boolean;
  readonly stripFrames: number;
  readonly file: string;
  readonly durationMs: number;
  readonly seekFound: boolean | null;
  readonly flushSteps: number;
  readonly telemetry: CaptureTelemetrySnapshot;
  readonly consoleErrors: readonly string[];
}

export interface CaptureManifest {
  readonly generatedAt: string;
  readonly source: 'catalog' | 'smoke-fallback';
  readonly baseUrl: string;
  readonly totalCaptures: number;
  readonly entries: readonly CaptureManifestEntry[];
}
