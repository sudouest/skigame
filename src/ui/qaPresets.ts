import { getStageDef, GOAL_STAGE_ID } from '../content/stages';
import type { TerrainExperimentSpec } from '../content/types';
import { clamp } from '../core/math';

export type QaFeaturePresetId =
  | 'none'
  | 'snowBridge'
  | 'snowBridgeJump'
  | 'snowBridgeCenter'
  | 'halfpipe'
  | 'bankedBerm'
  | 'splitShelf'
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
    id: 'snowBridge',
    label: 'Snow Bridge',
    defaultStageId: 'sunny-blue',
    experiment: { kind: 'snowBridge', offsetX: -4.8, withJumpOption: true },
  },
  {
    id: 'snowBridgeJump',
    label: 'Snow Bridge (Jump)',
    defaultStageId: 'sunny-blue',
    experiment: {
      kind: 'snowBridge',
      offsetX: -4.8,
      withJumpOption: true,
      startOnJumpLine: true,
    },
  },
  {
    id: 'snowBridgeCenter',
    label: 'Snow Bridge (Center)',
    defaultStageId: 'sunny-blue',
    experiment: { kind: 'snowBridge', offsetX: 0, withJumpOption: false },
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
    id: 'splitShelf',
    label: 'Split Shelf',
    defaultStageId: 'sunny-blue',
    experiment: { kind: 'splitShelf', highSign: -1 },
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
  snowBridge: QA_FEATURE_PRESETS[1]!,
  snowBridgeJump: QA_FEATURE_PRESETS[2]!,
  snowBridgeCenter: QA_FEATURE_PRESETS[3]!,
  halfpipe: QA_FEATURE_PRESETS[4]!,
  bankedBerm: QA_FEATURE_PRESETS[5]!,
  splitShelf: QA_FEATURE_PRESETS[6]!,
  terracedCliffs: QA_FEATURE_PRESETS[7]!,
  sideSpurPipe: QA_FEATURE_PRESETS[8]!,
  sideSpurGully: QA_FEATURE_PRESETS[9]!,
};

const FEATURE_ALIASES: Readonly<Record<string, QaFeaturePresetId>> = {
  none: 'none',
  bridge: 'snowBridge',
  snowbridge: 'snowBridge',
  'snow-bridge': 'snowBridge',
  'bridge-jump': 'snowBridgeJump',
  'snowbridge-jump': 'snowBridgeJump',
  snowbridgejump: 'snowBridgeJump',
  jump: 'snowBridgeJump',
  'bridge-center': 'snowBridgeCenter',
  'snowbridge-center': 'snowBridgeCenter',
  snowbridgecenter: 'snowBridgeCenter',
  halfpipe: 'halfpipe',
  'half-pipe': 'halfpipe',
  berm: 'bankedBerm',
  bankedberm: 'bankedBerm',
  'banked-berm': 'bankedBerm',
  shelf: 'splitShelf',
  splitshelf: 'splitShelf',
  'split-shelf': 'splitShelf',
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

export type QaCameraPresetId = 'chase' | 'overview' | 'side' | 'abutment' | 'under';

export interface QaCameraPresetSpec {
  readonly id: QaCameraPresetId;
  readonly label: string;
  readonly title: string;
}

export const QA_CAMERA_PRESETS: readonly QaCameraPresetSpec[] = [
  { id: 'chase', label: 'Chase', title: 'Normal chase camera [Shift+C]' },
  { id: 'overview', label: '3/4', title: 'Elevated 3/4 canyon overview [C]' },
  { id: 'side', label: 'Side', title: 'Side arch elevation profile [C]' },
  { id: 'abutment', label: 'Lip', title: 'Entry abutment & apron close-up [C]' },
  { id: 'under', label: 'Under', title: 'Gorge-floor underside vault view [C]' },
];

const CAMERA_ALIASES: Readonly<Record<string, QaCameraPresetId>> = {
  chase: 'chase',
  overview: 'overview',
  '3/4': 'overview',
  '34': 'overview',
  side: 'side',
  arch: 'side',
  profile: 'side',
  abutment: 'abutment',
  lip: 'abutment',
  closeup: 'abutment',
  under: 'under',
  underside: 'under',
  gorge: 'under',
};

export function nextQaCameraPreset(current: QaCameraPresetId): QaCameraPresetId {
  for (let i = 0; i < QA_CAMERA_PRESETS.length; i++) {
    if (QA_CAMERA_PRESETS[i]!.id === current) {
      return QA_CAMERA_PRESETS[(i + 1) % QA_CAMERA_PRESETS.length]!.id;
    }
  }
  return 'chase';
}

export function resolveQaCameraPreset(
  raw: string | null | undefined,
): QaCameraPresetId | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  return CAMERA_ALIASES[key] ?? null;
}

export interface QaBootParams {
  readonly feature: QaFeaturePresetId | null;
  readonly stage: string | null;
  readonly camera: QaCameraPresetId | null;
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
 * (e.g. `?feature=bridge&stage=sunny-blue&cam=side&tod=0.58&blizzard=1&debug=1&seed=3072`).
 */
export function parseQaBootParams(search: string): QaBootParams {
  if (!search) {
    return {
      feature: null,
      stage: null,
      camera: null,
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

  const rawStage = params.get('stage')?.trim();
  const stage =
    rawStage && rawStage !== GOAL_STAGE_ID && getStageDef(rawStage) !== undefined
      ? rawStage
      : null;

  const camera = resolveQaCameraPreset(params.get('cam') ?? params.get('camera'));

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
    camera !== null ||
    tod !== null ||
    blizzard !== null ||
    debug !== null ||
    seed !== null ||
    qaOpen;

  return {
    feature,
    stage,
    camera,
    tod,
    blizzard,
    debug,
    seed,
    qaOpen,
    hasAny,
  };
}
