import { getStageDef, GOAL_STAGE_ID } from '../content/stages';
import {
  resolvePacingExperimentMode,
  type PacingExperimentMode,
  type TerrainExperimentSpec,
} from '../content/types';
import { clamp } from '../core/math';

export interface QaPacingOption {
  readonly mode: PacingExperimentMode;
  readonly label: string;
}

export const QA_PACING_OPTIONS: readonly QaPacingOption[] = [
  { mode: 'baseline', label: 'Baseline (Default)' },
  { mode: 'bag2zone', label: 'B1: Bag + 2-Zone' },
  { mode: 'director', label: 'B2: 4-State Director' },
  { mode: 'forks', label: 'B3: Fork Contracts' },
  { mode: 'setpieces', label: 'B4: Micro-Setpieces' },
  { mode: 'chapter-arc', label: 'B5: Chapter Arcs' },
  { mode: 'all', label: 'All Track B (B1–B5)' },
];

export type QaFeaturePresetId =
  | 'none'
  | 'crevasseBridge'
  | 'crevasseJump'
  | 'halfpipe'
  | 'bankedBerm'
  | 'terracedCliffs'
  | 'sideSpurPipe'
  | 'sideSpurGully';

export interface QaFeaturePreset {
  readonly id: QaFeaturePresetId;
  readonly label: string;
  readonly defaultStageId?: string;
  readonly experiment: TerrainExperimentSpec | null;
}

export const QA_FEATURE_PRESETS: readonly QaFeaturePreset[] = [
  {
    id: 'none',
    label: 'None (Normal Run)',
    experiment: null,
  },
  {
    id: 'crevasseBridge',
    label: 'Crevasse (Bridge)',
    defaultStageId: 'sunny-blue',
    experiment: { kind: 'crevasse', crossing: 'bridge', offsetX: -4.8 },
  },
  {
    id: 'crevasseJump',
    label: 'Crevasse (Jump)',
    defaultStageId: 'sunny-blue',
    experiment: { kind: 'crevasse', crossing: 'jump', offsetX: 4.2 },
  },
  {
    id: 'halfpipe',
    label: 'Half-Pipe',
    defaultStageId: 'sunny-blue',
    experiment: { kind: 'halfpipe' },
  },
  {
    id: 'bankedBerm',
    label: 'Banked Berm',
    defaultStageId: 'granite-gorge',
    experiment: { kind: 'bankedBerm', forceCurveK: 0.0115 },
  },
  {
    id: 'terracedCliffs',
    label: 'Terraced Cliffs',
    defaultStageId: 'sunny-blue',
    experiment: { kind: 'terracedCliffs' },
  },
  {
    id: 'sideSpurPipe',
    label: 'Side Spur (Tree Pipe)',
    defaultStageId: 'granite-gorge',
    experiment: {
      kind: 'sideSpur',
      spurTheme: 'treeHalfpipe',
      sideSign: 1,
      startInsideSpur: false,
    },
  },
  {
    id: 'sideSpurGully',
    label: 'Side Spur (Powder Gully)',
    defaultStageId: 'sunny-blue',
    experiment: {
      kind: 'sideSpur',
      spurTheme: 'powderGully',
      sideSign: 1,
      startInsideSpur: false,
    },
  },
];

const FEATURE_PRESET_BY_ID: Readonly<Record<QaFeaturePresetId, QaFeaturePreset>> = {
  none: QA_FEATURE_PRESETS[0]!,
  crevasseBridge: QA_FEATURE_PRESETS[1]!,
  crevasseJump: QA_FEATURE_PRESETS[2]!,
  halfpipe: QA_FEATURE_PRESETS[3]!,
  bankedBerm: QA_FEATURE_PRESETS[4]!,
  terracedCliffs: QA_FEATURE_PRESETS[5]!,
  sideSpurPipe: QA_FEATURE_PRESETS[6]!,
  sideSpurGully: QA_FEATURE_PRESETS[7]!,
};

const FEATURE_ALIASES: Readonly<Record<string, QaFeaturePresetId>> = {
  none: 'none',
  crevasse: 'crevasseBridge',
  'crevasse-bridge': 'crevasseBridge',
  crevassebridge: 'crevasseBridge',
  bridge: 'crevasseBridge',
  snowbridge: 'crevasseBridge',
  'snow-bridge': 'crevasseBridge',
  'crevasse-jump': 'crevasseJump',
  crevassejump: 'crevasseJump',
  'bridge-jump': 'crevasseJump',
  'snowbridge-jump': 'crevasseJump',
  snowbridgejump: 'crevasseJump',
  jump: 'crevasseJump',
  halfpipe: 'halfpipe',
  'half-pipe': 'halfpipe',
  berm: 'bankedBerm',
  bankedberm: 'bankedBerm',
  'banked-berm': 'bankedBerm',
  cliffs: 'terracedCliffs',
  terracedcliffs: 'terracedCliffs',
  'terraced-cliffs': 'terracedCliffs',
  'spur-pipe': 'sideSpurPipe',
  sidespurpipe: 'sideSpurPipe',
  'side-spur-pipe': 'sideSpurPipe',
  'spur-gully': 'sideSpurGully',
  sidespurgully: 'sideSpurGully',
  'side-spur-gully': 'sideSpurGully',
};

export function getQaFeaturePreset(id: QaFeaturePresetId): QaFeaturePreset {
  return FEATURE_PRESET_BY_ID[id];
}

export function resolveQaFeaturePreset(
  raw: string | null | undefined,
): QaFeaturePresetId | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  return FEATURE_ALIASES[key] ?? null;
}

export interface QaBootParams {
  readonly feature: QaFeaturePresetId | null;
  readonly stage: string | null;
  readonly pacing: PacingExperimentMode | null;
  readonly inspect: boolean;
  readonly tod: number | null;
  readonly blizzard: boolean | null;
  readonly debug: boolean | null;
  readonly seed: number | null;
  readonly qaOpen: boolean;
  readonly hasAny: boolean;
}

function parseBoolFlag(raw: string | null): boolean | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  if (norm === '1' || norm === 'true') return true;
  if (norm === '0' || norm === 'false') return false;
  return null;
}

/**
 * Parses URL deep-link query parameters for instant visual QA boots
 * (e.g. `?feature=bridge&stage=sunny-blue&inspect=1&tod=0.58&blizzard=1&debug=1&seed=3072`).
 */
export function parseQaBootParams(search: string): QaBootParams {
  if (!search) {
    return {
      feature: null,
      stage: null,
      pacing: null,
      inspect: false,
      tod: null,
      blizzard: null,
      debug: null,
      seed: null,
      qaOpen: false,
      hasAny: false,
    };
  }
  const query = search.startsWith('?') ? search.slice(1) : search;
  const params = new URLSearchParams(query);

  const feature = resolveQaFeaturePreset(params.get('feature'));
  const pacing = resolvePacingExperimentMode(params.get('pacing'));

  const rawStage = params.get('stage')?.trim();
  const stage =
    rawStage && rawStage !== GOAL_STAGE_ID && getStageDef(rawStage) !== undefined
      ? rawStage
      : null;

  const inspectFlag = parseBoolFlag(params.get('inspect'));
  const rawCam = (params.get('cam') ?? params.get('camera'))?.trim().toLowerCase() ?? null;
  const inspect =
    inspectFlag === true ||
    (inspectFlag === null && (rawCam === 'inspect' || rawCam === '1' || rawCam === 'true'));

  let tod: number | null = null;
  const rawTod = params.get('tod');
  if (rawTod !== null && rawTod.trim().length > 0) {
    const parsedTod = Number(rawTod);
    if (Number.isFinite(parsedTod)) {
      tod = clamp(parsedTod, 0, 1);
    }
  }

  const blizzard = parseBoolFlag(params.get('blizzard'));
  const debug = parseBoolFlag(params.get('debug'));

  let seed: number | null = null;
  const rawSeed = params.get('seed');
  if (rawSeed !== null && rawSeed.trim().length > 0) {
    const parsedSeed = Number(rawSeed);
    if (Number.isFinite(parsedSeed) && Number.isInteger(parsedSeed)) {
      seed = parsedSeed;
    }
  }

  const rawQa = params.get('qa')?.trim().toLowerCase();
  const qaOpen = rawQa === '1' || rawQa === 'true' || rawQa === 'open';

  const hasAny =
    feature !== null ||
    stage !== null ||
    pacing !== null ||
    inspect ||
    tod !== null ||
    blizzard !== null ||
    debug !== null ||
    seed !== null ||
    qaOpen;

  return {
    feature,
    stage,
    pacing,
    inspect,
    tod,
    blizzard,
    debug,
    seed,
    qaOpen,
    hasAny,
  };
}
