import {
  CHAPTER_FANFARE_VARIANT_OPTIONS,
  DEFAULT_SOUND_VOLUMES,
  GOLDEN_GLOW_PRESET_OPTIONS,
  GROUP_CHEER_CLIP_OPTIONS,
  PICKUP_SOUND_PRESET_OPTIONS,
  SOLO_CHEER_CLIP_OPTIONS,
  SOUND_VOLUME_KEYS,
  TIMEOUT_SOUND_PRESET_OPTIONS,
  clampSoundVolume,
  createSoundVolumeMap,
  type GoldenGlowPreset,
  type PickupSoundPreset,
  type SoundVolumeKey,
  type SoundVolumeMap,
  type TimeoutSoundPreset,
} from '../audio';

export const SOUND_MIXER_STORAGE_KEY = 'skigame.soundMixer.v4';

export interface SoundMixerState {
  masterVolume: number;
  volumes: SoundVolumeMap;
  pickupPreset: PickupSoundPreset;
  goldenGlowPreset: GoldenGlowPreset;
  timeoutPreset: TimeoutSoundPreset;
  enabledFanfareIndices: number[];
  enabledSoloCheerClips: number[];
  enabledGroupCheerClips: number[];
  notes: string;
}

const DEFAULT_FANFARE_INDICES = CHAPTER_FANFARE_VARIANT_OPTIONS.map((o) => o.index);
const DEFAULT_SOLO_CLIPS = SOLO_CHEER_CLIP_OPTIONS.map((o) => o.index);
const DEFAULT_GROUP_CLIPS = GROUP_CHEER_CLIP_OPTIONS.map((o) => o.index);
const VALID_PICKUP_PRESETS = new Set<PickupSoundPreset>(
  PICKUP_SOUND_PRESET_OPTIONS.map((o) => o.id),
);
const VALID_GOLDEN_GLOW_PRESETS = new Set<GoldenGlowPreset>(
  GOLDEN_GLOW_PRESET_OPTIONS.map((o) => o.id),
);
const VALID_TIMEOUT_PRESETS = new Set<TimeoutSoundPreset>(
  TIMEOUT_SOUND_PRESET_OPTIONS.map((o) => o.id),
);

export function createDefaultMixerState(): SoundMixerState {
  return {
    masterVolume: 1.0,
    volumes: createSoundVolumeMap(),
    pickupPreset: 'sack_plop',
    goldenGlowPreset: 'harp_pluck',
    timeoutPreset: 'alpine_horn',
    enabledFanfareIndices: [...DEFAULT_FANFARE_INDICES],
    enabledSoloCheerClips: [...DEFAULT_SOLO_CLIPS],
    enabledGroupCheerClips: [...DEFAULT_GROUP_CLIPS],
    notes: '',
  };
}

export function formatVolumeDb(mul: number): string {
  if (!Number.isFinite(mul) || mul <= 0.0001) return '-∞ dB';
  const db = 20 * Math.log10(mul);
  if (Math.abs(db) < 0.05) return '+0.0 dB';
  return `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

export function formatVolumePercent(mul: number): string {
  const safe = Number.isFinite(mul) ? Math.max(0, mul) : 0;
  return `${Math.round(safe * 100)}%`;
}

export function getChangedVolumeKeys(volumes: Readonly<SoundVolumeMap>): SoundVolumeKey[] {
  const changed: SoundVolumeKey[] = [];
  for (let i = 0; i < SOUND_VOLUME_KEYS.length; i++) {
    const key = SOUND_VOLUME_KEYS[i]!;
    if (Math.abs(volumes[key] - DEFAULT_SOUND_VOLUMES[key]) > 0.001) {
      changed.push(key);
    }
  }
  return changed;
}

export function formatSoundMixerSnippet(state: SoundMixerState): string {
  const lines: string[] = [
    'Before Sunset — Sound Mix Settings',
    '==================================',
    'Changes from default (1.00 = current):',
  ];

  const changed = getChangedVolumeKeys(state.volumes);
  if (changed.length === 0) {
    lines.push('(none — all volumes at current 100% baseline)');
  } else {
    for (let i = 0; i < changed.length; i++) {
      const key = changed[i]!;
      const v = clampSoundVolume(state.volumes[key]);
      lines.push(`- ${key}: ${v.toFixed(2)} (${formatVolumePercent(v)}, ${formatVolumeDb(v)})`);
    }
  }

  if (Math.abs(state.masterVolume - 1.0) > 0.001) {
    const mv = clampSoundVolume(state.masterVolume);
    lines.push(
      `- master_monitor_volume: ${mv.toFixed(2)} (${formatVolumePercent(mv)}, ${formatVolumeDb(mv)})`,
    );
  }

  const fanfareIds = state.enabledFanfareIndices
    .map((idx) => CHAPTER_FANFARE_VARIANT_OPTIONS.find((o) => o.index === idx)?.id ?? String(idx))
    .join(', ');
  const soloClips = state.enabledSoloCheerClips.map((idx) => idx + 1).join(', ');
  const groupClips = state.enabledGroupCheerClips.map((idx) => idx + 1).join(', ');

  lines.push('');
  lines.push('Selections:');
  lines.push(`- present_pickup_preset: ${state.pickupPreset}`);
  lines.push(`- golden_glow_preset: ${state.goldenGlowPreset}`);
  lines.push(`- timeout_whiteout_preset: ${state.timeoutPreset}`);
  lines.push(`- chapter_fanfare_variants: [${fanfareIds}]`);
  lines.push(`- child_cheer_solo_clips: [${soloClips}]`);
  lines.push(`- children_cheer_group_clips: [${groupClips}]`);

  lines.push('');
  lines.push('Full volumes (JSON):');
  lines.push('{');
  for (let i = 0; i < SOUND_VOLUME_KEYS.length; i++) {
    const key = SOUND_VOLUME_KEYS[i]!;
    const v = clampSoundVolume(state.volumes[key]).toFixed(2);
    const comma = i < SOUND_VOLUME_KEYS.length - 1 ? ',' : '';
    lines.push(`  "${key}": ${v}${comma}`);
  }
  lines.push('}');

  const trimmedNotes = state.notes.trim();
  if (trimmedNotes.length > 0) {
    lines.push('');
    lines.push('Notes:');
    lines.push(trimmedNotes);
  }

  return lines.join('\n');
}

function sanitizeIndexList(raw: unknown, allowed: readonly number[]): number[] {
  if (!Array.isArray(raw)) return [...allowed];
  const out: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const val = raw[i];
    if (typeof val === 'number' && Number.isFinite(val)) {
      const n = Math.floor(val);
      if (allowed.includes(n) && !out.includes(n)) {
        out.push(n);
      }
    }
  }
  return out.length > 0 ? out : [...allowed];
}

export function readSavedMixerState(storage?: Storage | null): SoundMixerState {
  const fallback = createDefaultMixerState();
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;
  if (!target) return fallback;
  try {
    const rawText = target.getItem(SOUND_MIXER_STORAGE_KEY);
    if (!rawText) return fallback;
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return fallback;

    const masterVolume =
      typeof parsed.masterVolume === 'number' && Number.isFinite(parsed.masterVolume)
        ? clampSoundVolume(parsed.masterVolume)
        : 1.0;

    const volumes = createSoundVolumeMap(
      parsed.volumes && typeof parsed.volumes === 'object'
        ? (parsed.volumes as Partial<Readonly<SoundVolumeMap>>)
        : undefined,
    );

    const preset =
      typeof parsed.pickupPreset === 'string' &&
      VALID_PICKUP_PRESETS.has(parsed.pickupPreset as PickupSoundPreset)
        ? (parsed.pickupPreset as PickupSoundPreset)
        : 'sack_plop';

    const goldenGlowPreset =
      typeof parsed.goldenGlowPreset === 'string' &&
      VALID_GOLDEN_GLOW_PRESETS.has(parsed.goldenGlowPreset as GoldenGlowPreset)
        ? (parsed.goldenGlowPreset as GoldenGlowPreset)
        : 'harp_pluck';

    const timeoutPreset =
      typeof parsed.timeoutPreset === 'string' &&
      VALID_TIMEOUT_PRESETS.has(parsed.timeoutPreset as TimeoutSoundPreset)
        ? (parsed.timeoutPreset as TimeoutSoundPreset)
        : 'alpine_horn';

    return {
      masterVolume,
      volumes,
      pickupPreset: preset,
      goldenGlowPreset,
      timeoutPreset,
      enabledFanfareIndices: sanitizeIndexList(
        parsed.enabledFanfareIndices,
        DEFAULT_FANFARE_INDICES,
      ),
      enabledSoloCheerClips: sanitizeIndexList(parsed.enabledSoloCheerClips, DEFAULT_SOLO_CLIPS),
      enabledGroupCheerClips: sanitizeIndexList(parsed.enabledGroupCheerClips, DEFAULT_GROUP_CLIPS),
      notes: typeof parsed.notes === 'string' ? parsed.notes : '',
    };
  } catch {
    return fallback;
  }
}

export function writeSavedMixerState(state: SoundMixerState, storage?: Storage | null): void {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;
  if (!target) return;
  try {
    target.setItem(SOUND_MIXER_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private-browsing errors
  }
}

export function clearSavedMixerState(storage?: Storage | null): void {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;
  if (!target) return;
  try {
    target.removeItem(SOUND_MIXER_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
