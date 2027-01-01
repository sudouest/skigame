import {
  getDefaultStorage,
  safeGetStorageItem,
  safeRemoveStorageItem,
  safeSetStorageItem,
  type StorageReader,
  type StorageRemover,
  type StorageWriter,
} from './storageUtils';

export const DELIVERED_GIFT_STORAGE_KEY = 'skigame:hasDeliveredGift';

export function readHasDeliveredGift(
  storage: StorageReader | null = getDefaultStorage(),
): boolean {
  const raw = safeGetStorageItem(DELIVERED_GIFT_STORAGE_KEY, storage)?.trim().toLowerCase();
  return raw === 'true' || raw === '1';
}

export function writeHasDeliveredGift(
  delivered: boolean,
  storage: StorageWriter | null = getDefaultStorage(),
): void {
  safeSetStorageItem(DELIVERED_GIFT_STORAGE_KEY, delivered ? 'true' : 'false', storage);
}

export function clearHasDeliveredGift(
  storage: StorageRemover | null = getDefaultStorage(),
): void {
  safeRemoveStorageItem(DELIVERED_GIFT_STORAGE_KEY, storage);
}
