import type { TiltControlStatus } from '../core/input';
import type { ProfilerSnapshot } from '../core/profiler';
import type { ReadonlySimState } from '../sim/contracts';
import type { ChapterScoreRecords } from './campaignProgress';

export type OverlayMode = 'cover' | 'start' | 'playing' | 'paused' | 'gameover';
export type BookOpenSource = 'pointer' | 'keyboard';
export type MenuLoadingAction = 'start' | 'endless' | 'continue' | null;

export interface GameUIMenuShellData {
  readonly overlayMode: 'cover' | 'start';
  readonly muted: boolean;
  readonly tiltEnabled: boolean;
  readonly tiltStatus: TiltControlStatus;
  readonly hasSavedRun: boolean;
  readonly selectedChapter: number;
  readonly selectedSkierId: string;
  readonly highestUnlockedChapter: number;
  readonly allChaptersUnlocked: boolean;
  readonly chapterRecords: ChapterScoreRecords;
  readonly chapterRecordsVersion: number;
  readonly playedChaptersMask?: number;
  readonly loadingAction: MenuLoadingAction;
}

export interface RenderTelemetryStats {
  readonly drawCalls: number;
  readonly triangles: number;
  readonly geometries: number;
  readonly textures: number;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly pixelRatio: number;
  readonly antialias: boolean;
  readonly activeChunks: number;
  readonly queuedChunks: number;
  readonly activeObjects: number;
  readonly cachedObjects: number;
  readonly activeResources: number;
  readonly cachedResources: number;
  readonly contextLost: boolean;
}

export interface MutableRenderTelemetryStats {
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  canvasWidth: number;
  canvasHeight: number;
  pixelRatio: number;
  antialias: boolean;
  activeChunks: number;
  queuedChunks: number;
  activeObjects: number;
  cachedObjects: number;
  activeResources: number;
  cachedResources: number;
  contextLost: boolean;
}

export function createRenderTelemetryStats(): MutableRenderTelemetryStats {
  return {
    drawCalls: 0,
    triangles: 0,
    geometries: 0,
    textures: 0,
    canvasWidth: 0,
    canvasHeight: 0,
    pixelRatio: 1,
    antialias: false,
    activeChunks: 0,
    queuedChunks: 0,
    activeObjects: 0,
    cachedObjects: 0,
    activeResources: 0,
    cachedResources: 0,
    contextLost: false,
  };
}

export interface LeakCheckStatus {
  readonly hasRun: boolean;
  readonly checkedAtSec: number;
  readonly totalLeaks: number;
  readonly detachedObjects: number;
  readonly uncollectedResources: number;
  readonly untrackedSceneObjects: number;
  readonly persistingAcrossSnapshots: number;
}

export interface MutableLeakCheckStatus {
  hasRun: boolean;
  checkedAtSec: number;
  totalLeaks: number;
  detachedObjects: number;
  uncollectedResources: number;
  untrackedSceneObjects: number;
  persistingAcrossSnapshots: number;
}

export function createLeakCheckStatus(): MutableLeakCheckStatus {
  return {
    hasRun: false,
    checkedAtSec: 0,
    totalLeaks: 0,
    detachedObjects: 0,
    uncollectedResources: 0,
    untrackedSceneObjects: 0,
    persistingAcrossSnapshots: 0,
  };
}

export interface GameUICallbacks {
  onOpenBook?(source?: BookOpenSource): void;
  onCloseBook?(): void;
  onSelectChapter?(levelNumber: number): void;
  onStart(chapterNumber?: number): void;
  onStartEndless?(): void;
  onResume(): void;
  onContinueSavedRun?(): void;
  onRestart(): void;
  onReturnToMenu?(): void;
  onSelectSkier(skierId: string): void;
  onTogglePause(): void;
  onToggleMute?(): void;
  onToggleBlizzard(): void;
  onToggleDebugDraw(): void;
  onToggleTelemetry(): void;
  onSetTiltEnabled(enabled: boolean): void;
  onScrubClockRatio?(elapsedRatio01: number): void;
  onToggleDevMode?(): void;
}

export interface ProjectedScreenPoint {
  x: number;
  y: number;
  visible: boolean;
}

export type WorldToScreenProjector = (
  worldX: number,
  worldY: number,
  worldZ: number,
  out: ProjectedScreenPoint,
) => boolean;

export interface GameUIUpdateData {
  readonly simState: ReadonlySimState;
  readonly profiler: Readonly<ProfilerSnapshot>;
  readonly renderStats: RenderTelemetryStats;
  readonly leakStatus: LeakCheckStatus;
  readonly hasSteered: boolean;
  readonly debugDrawEnabled: boolean;
  readonly telemetryVisible: boolean;
  readonly fpsDisplayVisible?: boolean;
  readonly displayFps?: number;
  readonly muted?: boolean;
  readonly tiltEnabled: boolean;
  readonly tiltStatus: TiltControlStatus;
  readonly lastInputSource?: 'none' | 'keyboard' | 'touch';
  readonly overlayMode: OverlayMode;
  readonly hasPausedRun?: boolean;
  readonly hasSavedRun?: boolean;
  readonly actionsSwapped?: boolean;
  readonly selectedChapter?: number;
  readonly selectedSkierId?: string;
  readonly highestUnlockedChapter?: number;
  readonly allChaptersUnlocked?: boolean;
  readonly chapterRecords?: ChapterScoreRecords;
  readonly chapterRecordsVersion?: number;
  readonly playedChaptersMask?: number;
  readonly goalNewBest?: boolean;
  readonly loadingAction?: MenuLoadingAction;
  readonly projectWorldToScreen?: WorldToScreenProjector;
}
