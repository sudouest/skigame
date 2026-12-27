import type {
  CaptureGroup,
  CaptureTelemetrySnapshot,
  CaptureViewportId,
} from '../src/captureContract.ts';

export type {
  CaptureApplyResult,
  CaptureCameraOverride,
  CaptureControllerApi,
  CaptureForkMode,
  CaptureGroup,
  CaptureOverlayMode,
  CaptureScenarioInput,
  CaptureScenarioSpec,
  CaptureSeekFeature,
  CaptureStageId,
  CaptureStepInput,
  CaptureStripSpec,
  CaptureTelemetrySnapshot,
  CaptureViewportId,
  CaptureWhiteoutPhase,
  CaptureWindowController,
} from '../src/captureContract.ts';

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
  'terrain',
  'bridges',
] as const;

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
  desktop: { id: 'desktop', width: 1280, height: 720, deviceScaleFactor: 1, mobile: false },
  portrait: { id: 'portrait', width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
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
