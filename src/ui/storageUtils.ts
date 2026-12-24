export type StorageReader = Pick<Storage, 'getItem'>;
export type StorageWriter = Pick<Storage, 'setItem'>;
export type StorageRemover = Pick<Storage, 'removeItem'>;

export function getDefaultStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function safeGetStorageItem(
  key: string,
  storage: StorageReader | null = getDefaultStorage(),
): string | null {
  try {
    return storage ? storage.getItem(key) : null;
  } catch {
    return null;
  }
}

export function safeSetStorageItem(
  key: string,
  value: string,
  storage: StorageWriter | null = getDefaultStorage(),
): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // Ignore storage failures in private browsing / restricted WebViews
  }
}

export function safeRemoveStorageItem(
  key: string,
  storage: StorageRemover | null = getDefaultStorage(),
): void {
  try {
    storage?.removeItem(key);
  } catch {
    // Ignore storage failures in private browsing / restricted WebViews
  }
}
