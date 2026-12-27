import { describe, expect, it } from 'vitest';
import { SOUND_VOLUME_KEYS } from '../../audio';
import {
  SOUND_MIXER_STORAGE_KEY,
  clearSavedMixerState,
  createDefaultMixerState,
  formatSoundMixerSnippet,
  formatVolumeDb,
  getChangedVolumeKeys,
  readSavedMixerState,
  writeSavedMixerState,
} from '../soundMixerFormat';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe('soundMixerFormat', () => {
  it('formats volume multipliers as decibels cleanly', () => {
    expect(formatVolumeDb(0)).toBe('-∞ dB');
    expect(formatVolumeDb(1.0)).toBe('+0.0 dB');
    expect(formatVolumeDb(1.25)).toBe('+1.9 dB');
    expect(formatVolumeDb(0.5)).toBe('-6.0 dB');
  });

  it('lists no changes at default baseline and emits all 16 JSON volume keys', () => {
    const state = createDefaultMixerState();
    expect(SOUND_VOLUME_KEYS).toHaveLength(16);
    expect(getChangedVolumeKeys(state.volumes)).toEqual([]);
    const snippet = formatSoundMixerSnippet(state);
    expect(snippet).toContain('(none — all volumes at current 100% baseline)');
    expect(snippet).toContain('- present_pickup_preset: sack_plop');
    expect(snippet).toContain('- golden_glow_preset: harp_pluck');
    expect(snippet).toContain('- timeout_whiteout_preset: alpine_horn');
    expect(snippet).toContain('- chapter_fanfare_variants: [harp, sleigh, bell]');
    expect(snippet).toContain('- child_cheer_solo_clips: [1, 2, 3]');
    expect(snippet).toContain('- children_cheer_group_clips: [1, 2, 3]');
    expect(snippet).not.toContain('master_monitor_volume');
    expect(snippet).not.toContain('Notes:');
    for (const key of SOUND_VOLUME_KEYS) {
      expect(snippet).toContain(`"${key}": 1.00`);
    }
  });

  it('reports changed volumes, selections, non-default master volume, and trimmed notes', () => {
    const state = createDefaultMixerState();
    state.volumes.ski_land = 1.25;
    state.volumes.impact_wipeout = 0.6;
    state.masterVolume = 0.8;
    state.pickupPreset = 'sleigh_shake';
    state.goldenGlowPreset = 'celesta_gliss';
    state.timeoutPreset = 'vespers_bell';
    state.enabledFanfareIndices = [0, 2];
    state.enabledSoloCheerClips = [0, 2];
    state.enabledGroupCheerClips = [1];
    state.notes = '  Keep harp & village bell only.  ';

    expect(getChangedVolumeKeys(state.volumes)).toEqual(['ski_land', 'impact_wipeout']);
    const snippet = formatSoundMixerSnippet(state);
    expect(snippet).toContain('- ski_land: 1.25 (125%, +1.9 dB)');
    expect(snippet).toContain('- impact_wipeout: 0.60 (60%, -4.4 dB)');
    expect(snippet).toContain('- master_monitor_volume: 0.80 (80%, -1.9 dB)');
    expect(snippet).toContain('- present_pickup_preset: sleigh_shake');
    expect(snippet).toContain('- golden_glow_preset: celesta_gliss');
    expect(snippet).toContain('- timeout_whiteout_preset: vespers_bell');
    expect(snippet).toContain('- chapter_fanfare_variants: [harp, bell]');
    expect(snippet).toContain('- child_cheer_solo_clips: [1, 3]');
    expect(snippet).toContain('- children_cheer_group_clips: [2]');
    expect(snippet).toContain('Notes:\nKeep harp & village bell only.');
  });

  it('round-trips saved state through storage and sanitizes bad values', () => {
    const storage = createMemoryStorage();
    const state = createDefaultMixerState();
    state.volumes.deliver_paper = 1.4;
    state.pickupPreset = 'paper_pop';
    state.goldenGlowPreset = 'celesta_gliss';
    state.timeoutPreset = 'vespers_bell';
    state.enabledFanfareIndices = [1];
    state.notes = 'Test note';

    writeSavedMixerState(state, storage);
    const loaded = readSavedMixerState(storage);
    expect(loaded.volumes.deliver_paper).toBeCloseTo(1.4, 5);
    expect(loaded.pickupPreset).toBe('paper_pop');
    expect(loaded.goldenGlowPreset).toBe('celesta_gliss');
    expect(loaded.timeoutPreset).toBe('vespers_bell');
    expect(loaded.enabledFanfareIndices).toEqual([1]);
    expect(loaded.notes).toBe('Test note');

    storage.setItem(
      SOUND_MIXER_STORAGE_KEY,
      JSON.stringify({
        masterVolume: 9,
        volumes: { ski_land: -2, impact_wipeout: 3.5 },
        pickupPreset: 'invalid_preset',
        goldenGlowPreset: 'invalid_glow',
        timeoutPreset: 'invalid_timeout',
        enabledFanfareIndices: [],
      }),
    );
    const sanitized = readSavedMixerState(storage);
    expect(sanitized.masterVolume).toBe(2.0);
    expect(sanitized.volumes.ski_land).toBe(0);
    expect(sanitized.volumes.impact_wipeout).toBe(2.0);
    expect(sanitized.pickupPreset).toBe('sack_plop');
    expect(sanitized.goldenGlowPreset).toBe('harp_pluck');
    expect(sanitized.timeoutPreset).toBe('alpine_horn');
    expect(sanitized.enabledFanfareIndices).toEqual([0, 1, 2]);

    clearSavedMixerState(storage);
    expect(readSavedMixerState(storage).volumes.deliver_paper).toBe(1.0);
  });
});
