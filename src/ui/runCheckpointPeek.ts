import { isChapterUnlocked } from './campaignProgress';
import { getDefaultStorage, safeGetStorageItem, type StorageReader } from './storageUtils';

export const RUN_CHECKPOINT_STORAGE_KEY = 'skigame:runCheckpoint';
const MAX_STORED_CHECKPOINT_CHARS = 64 * 1024;
const EXPECTED_CHECKPOINT_SCHEMA_VERSION = 1;

export interface SavedRunCheckpointSummary {
  readonly campaignActive: boolean;
  readonly levelNumber: number;
  readonly skierId: string;
  readonly hasProgressed: boolean;
}

/**
 * Lightweight startup peek at persisted checkpoint storage with zero `src/sim/` runtime imports.
 * Full structural validation happens inside `runCheckpointStorage.ts` once `gameRuntime` loads.
 */
export function peekSavedRunSummary(
  storage: StorageReader | null = getDefaultStorage(),
  highestUnlockedChapter?: number,
  unlockAll?: boolean,
): SavedRunCheckpointSummary | null {
  const raw = safeGetStorageItem(RUN_CHECKPOINT_STORAGE_KEY, storage);
  if (!raw || raw.length > MAX_STORED_CHECKPOINT_CHARS) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as {
      schemaVersion?: unknown;
      kind?: unknown;
      world?: { forkMode?: unknown } | null;
      skierId?: unknown;
      gameMode?: unknown;
      campaign?: { active?: unknown; levelNumber?: unknown; levelElapsedSec?: unknown } | null;
    };
    if (obj.schemaVersion !== EXPECTED_CHECKPOINT_SCHEMA_VERSION) {
      return null;
    }
    if (!obj.world || obj.world.forkMode !== 'normal') {
      return null;
    }
    if (typeof obj.skierId !== 'string' || obj.skierId.length === 0) {
      return null;
    }
    const campaign = obj.campaign;
    if (!campaign || typeof campaign !== 'object') {
      return null;
    }
    if (campaign.active === true) {
      if (
        typeof campaign.levelNumber !== 'number' ||
        !Number.isInteger(campaign.levelNumber) ||
        !isChapterUnlocked(campaign.levelNumber, highestUnlockedChapter, unlockAll)
      ) {
        return null;
      }
      const hasProgressed =
        (typeof obj.kind === 'string' && obj.kind !== 'chapter_start') ||
        (typeof campaign.levelElapsedSec === 'number' &&
          Number.isFinite(campaign.levelElapsedSec) &&
          campaign.levelElapsedSec > 0);
      return {
        campaignActive: true,
        levelNumber: campaign.levelNumber,
        skierId: obj.skierId,
        hasProgressed,
      };
    }
    if (campaign.active === false && obj.gameMode === 'endless') {
      return {
        campaignActive: false,
        levelNumber: 1,
        skierId: obj.skierId,
        hasProgressed: typeof obj.kind === 'string' && obj.kind !== 'endless_start',
      };
    }
    return null;
  } catch {
    return null;
  }
}
