export const AUDIO_MUTED_STORAGE_KEY = 'skigame:audioMuted';

function getDefaultStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Reads persisted audio mute preference (`true` when muted, `false` otherwise).
 * Safely returns `false` in Node or restricted/private storage environments.
 */
export function readSavedAudioMutedPref(
  storage: Pick<Storage, 'getItem'> | null = getDefaultStorage(),
): boolean {
  try {
    if (!storage) return false;
    const raw = storage.getItem(AUDIO_MUTED_STORAGE_KEY);
    if (!raw) return false;
    const normalized = raw.trim().toLowerCase();
    return normalized === 'true' || normalized === '1';
  } catch {
    return false;
  }
}

/**
 * Persists audio mute preference cleanly, ignoring storage exceptions.
 */
export function writeSavedAudioMutedPref(
  muted: boolean,
  storage: Pick<Storage, 'setItem'> | null = getDefaultStorage(),
): void {
  try {
    if (!storage) return;
    storage.setItem(AUDIO_MUTED_STORAGE_KEY, muted ? 'true' : 'false');
  } catch {
    // Ignore storage failures in private browsing / restricted WebViews
  }
}

/**
 * Removes persisted audio mute preference, ignoring storage exceptions.
 */
export function clearSavedAudioMutedPref(
  storage: Pick<Storage, 'removeItem'> | null = getDefaultStorage(),
): void {
  try {
    if (!storage) return;
    storage.removeItem(AUDIO_MUTED_STORAGE_KEY);
  } catch {
    // Ignore storage failures in private browsing / restricted WebViews
  }
}
