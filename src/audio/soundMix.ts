import { clamp } from '../core/math';
import type {
  GoldenGlowPreset,
  PickupSoundPreset,
  SoundVolumeKey,
  SoundVolumeMap,
  TimeoutSoundPreset,
} from './types';

export const MIN_SOUND_VOLUME = 0;
export const MAX_SOUND_VOLUME = 2.0;

export const SOUND_VOLUME_KEYS: readonly SoundVolumeKey[] = [
  'ski_glide',
  'ski_carve',
  'heli_rotor',
  'push_off',
  'ski_land',
  'impact_stumble',
  'impact_wipeout',
  'present_pickup',
  'deliver_paper',
  'child_cheer_solo',
  'children_cheer_group',
  'golden_glow',
  'clock_tick',
  'chapter_fanfare',
  'timeout_whiteout',
  'whiteout_angels',
];

export const DEFAULT_SOUND_VOLUMES: Readonly<SoundVolumeMap> = {
  ski_glide: 1.0,
  ski_carve: 1.0,
  heli_rotor: 1.0,
  push_off: 1.0,
  ski_land: 1.0,
  impact_stumble: 1.0,
  impact_wipeout: 1.0,
  present_pickup: 1.0,
  deliver_paper: 1.0,
  child_cheer_solo: 1.0,
  children_cheer_group: 1.0,
  golden_glow: 1.0,
  clock_tick: 1.0,
  chapter_fanfare: 1.0,
  timeout_whiteout: 1.0,
  whiteout_angels: 1.0,
};

export function clampSoundVolume(val: number): number {
  if (!Number.isFinite(val)) return 1.0;
  return clamp(val, MIN_SOUND_VOLUME, MAX_SOUND_VOLUME);
}

export function createSoundVolumeMap(
  overrides?: Partial<Readonly<SoundVolumeMap>>,
): SoundVolumeMap {
  const out: SoundVolumeMap = { ...DEFAULT_SOUND_VOLUMES };
  if (!overrides) return out;
  for (let i = 0; i < SOUND_VOLUME_KEYS.length; i++) {
    const key = SOUND_VOLUME_KEYS[i]!;
    const v = overrides[key];
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[key] = clampSoundVolume(v);
    }
  }
  return out;
}

export interface PickupSoundPresetOption {
  readonly id: PickupSoundPreset;
  readonly label: string;
}

export const PICKUP_SOUND_PRESET_OPTIONS: readonly PickupSoundPresetOption[] = [
  { id: 'sack_plop', label: 'Cloth Sack Plop' },
  { id: 'sleigh_shake', label: 'Sleigh Bell Shake' },
  { id: 'paper_pop', label: 'Paper Crinkle Pop' },
];

export interface GoldenGlowPresetOption {
  readonly id: GoldenGlowPreset;
  readonly label: string;
}

export const GOLDEN_GLOW_PRESET_OPTIONS: readonly GoldenGlowPresetOption[] = [
  { id: 'harp_pluck', label: 'Solo Harp Pluck' },
  { id: 'synth', label: 'Synth Arpeggio' },
  { id: 'celesta_gliss', label: 'Celesta / Music Box' },
  { id: 'wind_chime', label: 'Wind-Chime Brush' },
  { id: 'sleigh_chime', label: 'Sleigh + Chime' },
];

export interface TimeoutSoundPresetOption {
  readonly id: TimeoutSoundPreset;
  readonly label: string;
}

export const TIMEOUT_SOUND_PRESET_OPTIONS: readonly TimeoutSoundPresetOption[] = [
  { id: 'alpine_horn', label: 'Alpine Horn' },
  { id: 'synth', label: 'Synth Cadence' },
  { id: 'vespers_bell', label: 'Vespers Bell' },
  { id: 'harp_sigh', label: 'Harp Sigh' },
  { id: 'music_box', label: 'Music-Box Lullaby' },
  { id: 'whiteout_swell', label: 'Whiteout + Angels' },
];

export interface ChapterFanfareVariantOption {
  readonly index: number;
  readonly id: string;
  readonly label: string;
}

export const CHAPTER_FANFARE_VARIANT_OPTIONS: readonly ChapterFanfareVariantOption[] = [
  { index: 0, id: 'harp', label: 'Harp Flourish' },
  { index: 1, id: 'sleigh', label: 'Sleigh Bells + Chime' },
  { index: 2, id: 'bell', label: 'Village Bell Peal' },
];

export interface CheerClipOption {
  readonly index: number;
  readonly label: string;
}

export const SOLO_CHEER_CLIP_OPTIONS: readonly CheerClipOption[] = [
  { index: 0, label: 'Clip 1 ("Yay!")' },
  { index: 1, label: 'Clip 2 ("Woohoo!")' },
  { index: 2, label: 'Clip 3 ("Oh boy!")' },
];

export const GROUP_CHEER_CLIP_OPTIONS: readonly CheerClipOption[] = [
  { index: 0, label: 'Clip 1' },
  { index: 1, label: 'Clip 2' },
  { index: 2, label: 'Clip 3' },
];
