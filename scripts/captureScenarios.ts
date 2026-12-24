export type CaptureGroup =
  | 'weather'
  | 'biomes'
  | 'action'
  | 'characters'
  | 'gates'
  | 'landmarks'
  | 'tod'
  | 'vfx'
  | 'ui';

export type CaptureViewportId =
  | 'desktop'
  | 'portrait'
  | 'compact-portrait'
  | 'short-landscape';

export type CaptureStageId =
  | 'powder-bowl'
  | 'sunny-blue'
  | 'granite-gorge'
  | 'icy-black'
  | 'blizzard-ridge';

export type CaptureFeatureId =
  | 'ramp'
  | 'fork'
  | 'divider'
  | 'delivery'
  | 'slalom'
  | 'bear'
  | 'ice'
  | 'powder'
  | 'chapter-gate';

export interface CaptureCameraOverride {
  readonly mode: 'skier-relative' | 'world';
  readonly offsetX: number;
  readonly offsetY: number;
  readonly offsetZ: number;
  readonly lookAtOffsetX: number;
  readonly lookAtOffsetY: number;
  readonly lookAtOffsetZ: number;
  readonly fovDeg?: number;
}

export interface CaptureStepInput {
  readonly ticks: number;
  readonly steer?: number;
  readonly brake?: boolean;
  readonly pushOff?: boolean;
}

export interface CaptureStripSpec {
  readonly frames: number;
  readonly stepTicksBetweenFrames: number;
  readonly steer?: number;
  readonly brake?: boolean;
}

export interface CaptureScenarioSpec {
  readonly id: string;
  readonly group: CaptureGroup;
  readonly title: string;
  readonly description: string;
  readonly viewports?: readonly CaptureViewportId[];
  readonly seed?: number;
  readonly gameMode?: 'campaign' | 'endless' | 'sunset';
  readonly campaignLevel?: number;
  readonly startStageId?: CaptureStageId;
  readonly forkMode?: 'normal' | 'lock' | 'tour';
  readonly skierId?: string;
  readonly overlayMode?: 'cover' | 'start' | 'playing' | 'paused' | 'gameover';
  readonly subpage?: 'none' | 'help' | 'settings';
  readonly devPanelOpen?: boolean;
  readonly debugDraw?: boolean;
  readonly telemetryVisible?: boolean;
  readonly clockElapsedRatio?: number;
  readonly blizzardEnabled?: boolean;
  readonly hideHud?: boolean;
  readonly jumpToGoalStage?: boolean;
  readonly seekFeature?: CaptureFeatureId;
  readonly targetDistanceOffsetM?: number;
  readonly carriedPresentsCount?: number;
  readonly goldenGlowSec?: number;
  readonly triggerStumble?: boolean;
  readonly triggerWipeout?: boolean;
  readonly triggerWhiteoutPhase?: 'closing' | 'hold' | 'opening-dawn' | 'opening-late';
  readonly warmupSteps?: readonly CaptureStepInput[];
  readonly strip?: CaptureStripSpec;
  readonly camera?: CaptureCameraOverride;
}

export interface CaptureScenarioFilter {
  readonly ids?: readonly string[];
  readonly groups?: readonly CaptureGroup[];
  readonly group?: CaptureGroup;
}

export const CAPTURE_GROUPS: readonly CaptureGroup[] = [
  'weather',
  'biomes',
  'action',
  'characters',
  'gates',
  'landmarks',
  'tod',
  'vfx',
  'ui',
];

const DEFAULT_SEED = 1042;

const FRONT_THREE_QUARTER_CAMERA: CaptureCameraOverride = {
  mode: 'skier-relative',
  offsetX: 2.2,
  offsetY: 1.75,
  offsetZ: -3.5,
  lookAtOffsetX: 0,
  lookAtOffsetY: 0.95,
  lookAtOffsetZ: 0,
  fovDeg: 40,
};

const REAR_PACK_CAMERA: CaptureCameraOverride = {
  mode: 'skier-relative',
  offsetX: 2.6,
  offsetY: 2.7,
  offsetZ: 4.8,
  lookAtOffsetX: 0,
  lookAtOffsetY: 1.55,
  lookAtOffsetZ: 0,
  fovDeg: 46,
};

const PUSH_OFF_AND_GLIDE: readonly CaptureStepInput[] = [
  { ticks: 1, pushOff: true },
  { ticks: 90, steer: 0 },
];

export const CAPTURE_SCENARIOS: readonly CaptureScenarioSpec[] = [
  // ── Weather ───────────────────────────────────────────────────────────────
  {
    id: 'weather-sunny-stationary',
    group: 'weather',
    title: 'Sunny Diamond-Dust (Stationary)',
    description:
      'Stationary opening frame on Powder Bowl Meadow under calm sunny weather to verify gentle drifting diamond-dust sparkle sprites with zero wind streak.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    blizzardEnabled: false,
    hideHud: true,
    warmupSteps: [{ ticks: 24 }],
  },
  {
    id: 'weather-sunny-fast-strip',
    group: 'weather',
    title: 'Sunny Diamond-Dust (Fast Skiing Strip)',
    description:
      'Three-frame contact sheet skiing fast down Powder Bowl in sunny weather to verify diamond-dust motion parallax and lack of static screen-locked specks.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    blizzardEnabled: false,
    hideHud: true,
    warmupSteps: PUSH_OFF_AND_GLIDE,
    strip: { frames: 3, stepTicksBetweenFrames: 12, steer: 0.12 },
  },
  {
    id: 'weather-crisp-spindrift',
    group: 'weather',
    title: 'Crisp Mountain Snow & Spindrift',
    description:
      'Granite Gorge under crisp mountain snow to inspect mid-density falling flakes, low-altitude ground spindrift wisps, and atmospheric fog depth.',
    seed: 2048,
    gameMode: 'endless',
    startStageId: 'granite-gorge',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    blizzardEnabled: false,
    hideHud: true,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 75, steer: 0.08 },
    ],
  },
  {
    id: 'weather-blizzard-day-strip',
    group: 'weather',
    title: 'Blizzard Day Strip',
    description:
      'Three-frame strip on Blizzard Ridge during daytime blizzard conditions checking wind-slanted snowfall density, spindrift sheets, fog clamping, and visibility.',
    seed: 3091,
    gameMode: 'endless',
    startStageId: 'blizzard-ridge',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    blizzardEnabled: true,
    hideHud: true,
    warmupSteps: PUSH_OFF_AND_GLIDE,
    strip: { frames: 3, stepTicksBetweenFrames: 10, steer: 0.08 },
  },
  {
    id: 'weather-blizzard-midnight-strip',
    group: 'weather',
    title: 'Blizzard Midnight Strip',
    description:
      'Three-frame strip on Blizzard Ridge at starry midnight (clockElapsedRatio 1.0) verifying cool night-tinted blizzard snow particles and silhouette contrast.',
    seed: 3091,
    gameMode: 'endless',
    startStageId: 'blizzard-ridge',
    skierId: 'skier_badger',
    overlayMode: 'playing',
    clockElapsedRatio: 1.0,
    blizzardEnabled: true,
    hideHud: true,
    warmupSteps: PUSH_OFF_AND_GLIDE,
    strip: { frames: 3, stepTicksBetweenFrames: 10, steer: -0.08 },
  },
  {
    id: 'weather-parallax-fast-strip',
    group: 'weather',
    title: 'World-Space Snow Speed Parallax Strip',
    description:
      'Three tight frames skiing fast on Blizzard Ridge with blizzard forced on to confirm snow particles rush past in world space rather than remaining anchored to the camera.',
    seed: 4420,
    gameMode: 'endless',
    startStageId: 'blizzard-ridge',
    skierId: 'skier_jackalope',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    blizzardEnabled: true,
    hideHud: true,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 99, steer: 0 },
    ],
    strip: { frames: 3, stepTicksBetweenFrames: 8, steer: 0 },
  },

  // ── Biomes ────────────────────────────────────────────────────────────────
  {
    id: 'biome-powder-bowl',
    group: 'biomes',
    title: 'Biome: Powder Bowl Meadow',
    description:
      'Wide green-circle alpine powder basin with gentle curves, pine glades, warm sunny palette, and alpine bowl flanking walls.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    forkMode: 'lock',
    skierId: 'skier_badger',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 70, steer: 0 },
    ],
  },
  {
    id: 'biome-sunny-blue',
    group: 'biomes',
    title: 'Biome: Sunny Blue Run',
    description:
      'Classic blue-square packed cruiser framed by rolling hills, balanced snow/shadow contrast, and steady mid-slope rollers.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'sunny-blue',
    forkMode: 'lock',
    skierId: 'skier_gnome',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 70, steer: 0 },
    ],
  },
  {
    id: 'biome-granite-gorge',
    group: 'biomes',
    title: 'Biome: Granite Gorge',
    description:
      'Narrower blue canyon run flanked by towering granite canyon walls, bolder rock clusters, and crisp alpine weather.',
    seed: 1882,
    gameMode: 'endless',
    startStageId: 'granite-gorge',
    forkMode: 'lock',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 70, steer: 0 },
    ],
  },
  {
    id: 'biome-icy-black',
    group: 'biomes',
    title: 'Biome: Icy Black Diamond',
    description:
      'Steep black-diamond glacial chute pairing a left canyon wall, right-side chasm drop-off, spiky rocks, and cyan ice patches.',
    seed: 2219,
    gameMode: 'endless',
    startStageId: 'icy-black',
    forkMode: 'lock',
    skierId: 'skier_jackalope',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 70, steer: 0 },
    ],
  },
  {
    id: 'biome-blizzard-ridge',
    group: 'biomes',
    title: 'Biome: Blizzard Ridge',
    description:
      'Wind-scoured peak pairing a left-side abyss with a right-side banked alpine bowl, frosted pines, and heavy blizzard atmosphere.',
    seed: 3091,
    gameMode: 'endless',
    startStageId: 'blizzard-ridge',
    forkMode: 'lock',
    skierId: 'skier_jackalope',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    blizzardEnabled: true,
    hideHud: true,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 70, steer: 0 },
    ],
  },
  {
    id: 'biome-fork-approach',
    group: 'biomes',
    title: 'Fork Approach Terrain',
    description:
      'Approach view looking down a widening trail Y-split in Granite Gorge verifying seamless branch ribbons, chasm/ridge join, and fork gate sightline.',
    seed: 1882,
    gameMode: 'endless',
    startStageId: 'granite-gorge',
    forkMode: 'normal',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    seekFeature: 'fork',
    targetDistanceOffsetM: -32,
    warmupSteps: [{ ticks: 1, pushOff: true }, { ticks: 12 }],
  },
  {
    id: 'biome-island-divider',
    group: 'biomes',
    title: 'Trail Island Divider',
    description:
      'Mid-trail tree-and-rock island divider splitting the piste smoothly around a raised central mound in Granite Gorge.',
    seed: 1882,
    gameMode: 'endless',
    startStageId: 'granite-gorge',
    forkMode: 'normal',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    seekFeature: 'divider',
    targetDistanceOffsetM: -18,
    warmupSteps: [{ ticks: 1, pushOff: true }, { ticks: 10 }],
  },

  // ── Action ────────────────────────────────────────────────────────────────
  {
    id: 'action-ramp-jump-strip',
    group: 'action',
    title: 'Ski Jump Ramp (Approach + Mid-Air Strip)',
    description:
      'Three-frame strip approaching, launching off, and soaring above a ski jump ramp on Icy Black Diamond checking launch lip alignment and air pose.',
    seed: 2219,
    gameMode: 'endless',
    startStageId: 'icy-black',
    skierId: 'skier_jackalope',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    seekFeature: 'ramp',
    targetDistanceOffsetM: -11,
    warmupSteps: [{ ticks: 1, pushOff: true }, { ticks: 5 }],
    strip: { frames: 3, stepTicksBetweenFrames: 16, steer: 0 },
  },
  {
    id: 'action-carve-packed',
    group: 'action',
    title: 'High-Speed Packed Snow Carving',
    description:
      'Sustained right carve on Sunny Blue Run inspecting ski lean, dual carve track ribbons, and crisp packed-snow edge spray.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'sunny-blue',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 70, steer: 0 },
      { ticks: 32, steer: 0.85 },
    ],
  },
  {
    id: 'action-carve-powder',
    group: 'action',
    title: 'Deep Powder Carving Spray',
    description:
      'Carving across a powder patch in Powder Bowl Meadow verifying fuller powder rooster-tail plumes and deeper carve tracks.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_gnome',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    seekFeature: 'powder',
    targetDistanceOffsetM: -8,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 26, steer: -0.82 },
    ],
  },
  {
    id: 'action-carve-ice',
    group: 'action',
    title: 'Glacial Ice Carving & Shimmer',
    description:
      'Hard edge turn across an ice patch on Icy Black Diamond inspecting glossy cyan ice contrast, sharp spray shards, and ski chatter readability.',
    seed: 2219,
    gameMode: 'endless',
    startStageId: 'icy-black',
    skierId: 'skier_nutcracker',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    seekFeature: 'ice',
    targetDistanceOffsetM: -8,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 24, steer: 0.8 },
    ],
  },
  {
    id: 'action-golden-glow-tracks',
    group: 'action',
    title: 'Golden Glow Carve Tracks',
    description:
      'High-speed carve with active Golden Glow buff checking luminous gold ski tracks, warm aura illumination, and crisp rider contrast.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'sunny-blue',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    goldenGlowSec: 4.5,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 65, steer: 0 },
      { ticks: 28, steer: -0.75 },
    ],
  },
  {
    id: 'action-portrait-framing',
    group: 'action',
    title: 'Portrait Gameplay Framing Check',
    description:
      'Vertical mobile viewport check while carving downhill on Sunny Blue Run ensuring comfortable look-ahead sightlines and clear side clearance.',
    viewports: ['portrait'],
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'sunny-blue',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: false,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 70, steer: 0 },
      { ticks: 20, steer: 0.5 },
    ],
  },

  // ── Characters ────────────────────────────────────────────────────────────
  {
    id: 'character-fox',
    group: 'characters',
    title: 'Skier Showcase: Fox',
    description:
      'Front 3/4 showcase of skier_fox checking ears, scarf, jacket palette, outline crispness, and grounded ski placement.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    warmupSteps: [{ ticks: 12 }],
    camera: FRONT_THREE_QUARTER_CAMERA,
  },
  {
    id: 'character-badger',
    group: 'characters',
    title: 'Skier Showcase: Badger',
    description:
      'Front 3/4 showcase of skier_badger checking striped snout, lantern/scarf trim, stocky silhouette, and warm alpine palette.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_badger',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    warmupSteps: [{ ticks: 12 }],
    camera: FRONT_THREE_QUARTER_CAMERA,
  },
  {
    id: 'character-jackalope',
    group: 'characters',
    title: 'Skier Showcase: Jackalope',
    description:
      'Front 3/4 showcase of skier_jackalope checking antler geometry, tall ears, red scarf accent, and sleek racer posture.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_jackalope',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    warmupSteps: [{ ticks: 12 }],
    camera: FRONT_THREE_QUARTER_CAMERA,
  },
  {
    id: 'character-gnome',
    group: 'characters',
    title: 'Skier Showcase: Gnome',
    description:
      'Front 3/4 showcase of skier_gnome checking pointed crimson hat, beard proportions, coat trim, and ski stance.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_gnome',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    warmupSteps: [{ ticks: 12 }],
    camera: FRONT_THREE_QUARTER_CAMERA,
  },
  {
    id: 'character-nutcracker',
    group: 'characters',
    title: 'Skier Showcase: Nutcracker',
    description:
      'Front 3/4 showcase of skier_nutcracker checking tall shako hat, gold braid trim, emerald-and-crimson coat, and posture.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_nutcracker',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    warmupSteps: [{ ticks: 12 }],
    camera: FRONT_THREE_QUARTER_CAMERA,
  },
  {
    id: 'character-clockwork',
    group: 'characters',
    title: 'Skier Showcase: Clockwork Man',
    description:
      'Front 3/4 showcase of skier_clockwork checking brass finish, porcelain face dial, wind-up motif, and warm storybook outlines.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_clockwork',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    warmupSteps: [{ ticks: 12 }],
    camera: FRONT_THREE_QUARTER_CAMERA,
  },
  {
    id: 'character-backpack-5',
    group: 'characters',
    title: 'Backpack Stack: 5 Gifts (1-Column)',
    description:
      'Rear 3/4 view with 5 carried presents verifying single-column gift stack spacing, ribbon readability, and backpack harness fit.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    carriedPresentsCount: 5,
    warmupSteps: [{ ticks: 12 }],
    camera: REAR_PACK_CAMERA,
  },
  {
    id: 'character-backpack-12',
    group: 'characters',
    title: 'Backpack Stack: 12 Gifts (2-Column)',
    description:
      'Rear 3/4 view with 12 carried presents verifying full two-column gift stack layout, balance, and zero clipping into hat or skis.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    carriedPresentsCount: 12,
    warmupSteps: [{ ticks: 12 }],
    camera: REAR_PACK_CAMERA,
  },
  {
    id: 'character-snowplow-brake',
    group: 'characters',
    title: 'Snowplow Brake Wedge Pose',
    description:
      'Active braking while gliding downhill on Sunny Blue Run checking inward ski wedge angle, knee bend, and billowing snowplow spray.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'sunny-blue',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 65, steer: 0 },
      { ticks: 18, brake: true },
    ],
  },
  {
    id: 'character-wipeout-ragdoll',
    group: 'characters',
    title: 'Wipeout Ragdoll & Recovery',
    description:
      'Triggered wipeout tumbling state verifying detached ski/pole spread, ragdoll articulation, snow puff burst, and ground clearance.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'sunny-blue',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    triggerWipeout: true,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 48, steer: 0 },
    ],
    camera: {
      mode: 'skier-relative',
      offsetX: 3.2,
      offsetY: 2.2,
      offsetZ: 3.8,
      lookAtOffsetX: 0,
      lookAtOffsetY: 0.6,
      lookAtOffsetZ: 0,
      fovDeg: 48,
    },
  },

  // ── Gates ─────────────────────────────────────────────────────────────────
  {
    id: 'gate-chapter-entry',
    group: 'gates',
    title: 'Chapter Entry Trail Gate',
    description:
      'Campaign Level 1 entry arch (goal:chapter_1) inspecting timber grain, snow cap scallops, scrollwork braces, and painted signage legibility.',
    seed: DEFAULT_SEED,
    gameMode: 'campaign',
    campaignLevel: 1,
    startStageId: 'powder-bowl',
    skierId: 'skier_badger',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    seekFeature: 'chapter-gate',
    targetDistanceOffsetM: -22,
    warmupSteps: [{ ticks: 12 }],
  },
  {
    id: 'gate-fork-arches',
    group: 'gates',
    title: 'Fork Arch Gates (Mounted & Hanging)',
    description:
      'Paired fork trail gates in Granite Gorge showcasing opposite mounted-arch and scalloped-hanging signboard styles side by side.',
    seed: 1882,
    gameMode: 'endless',
    startStageId: 'granite-gorge',
    forkMode: 'normal',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    seekFeature: 'fork',
    targetDistanceOffsetM: -24,
    warmupSteps: [{ ticks: 12 }],
  },
  {
    id: 'gate-goal-choice',
    group: 'gates',
    title: 'Goal Stage Finish & 3-Way Choice Gates',
    description:
      'Wide campaign Finish Basin displaying the three side-by-side choice gates (Replay Chapter, Next Chapter, Begin Again) with crisp signage.',
    seed: DEFAULT_SEED,
    gameMode: 'campaign',
    campaignLevel: 1,
    startStageId: 'powder-bowl',
    skierId: 'skier_badger',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    jumpToGoalStage: true,
    warmupSteps: [{ ticks: 12 }],
    camera: {
      mode: 'skier-relative',
      offsetX: 0,
      offsetY: 8.5,
      offsetZ: -64,
      lookAtOffsetX: 0,
      lookAtOffsetY: 5.0,
      lookAtOffsetZ: -119,
      fovDeg: 58,
    },
  },
  {
    id: 'gate-slalom-calm',
    group: 'gates',
    title: 'Slalom Sun Flags (Calm Weather)',
    description:
      'Slalom gate pair on Sunny Blue Run in calm daylight inspecting cloth flag silhouette, bamboo poles, and trail contrast.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'sunny-blue',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    blizzardEnabled: false,
    hideHud: true,
    seekFeature: 'slalom',
    targetDistanceOffsetM: -18,
    warmupSteps: [{ ticks: 10 }],
  },
  {
    id: 'gate-slalom-blizzard',
    group: 'gates',
    title: 'Slalom Sun Flags (Blizzard Wind)',
    description:
      'Slalom gate pair on Blizzard Ridge under full blizzard conditions checking wind-whipped flag read and high-contrast visibility through storm fog.',
    seed: 3091,
    gameMode: 'endless',
    startStageId: 'blizzard-ridge',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    blizzardEnabled: true,
    hideHud: true,
    seekFeature: 'slalom',
    targetDistanceOffsetM: -18,
    warmupSteps: [{ ticks: 10 }],
  },

  // ── Landmarks ─────────────────────────────────────────────────────────────
  {
    id: 'landmark-delivery-plaza',
    group: 'landmarks',
    title: 'Delivery Village Plaza',
    description:
      'Daylight approach to a village_plaza delivery landmark verifying cabin silhouette, rising chimney smoke puffs, warm windows, and waiting children.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_badger',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    seekFeature: 'delivery',
    targetDistanceOffsetM: -24,
    warmupSteps: [{ ticks: 16 }],
  },
  {
    id: 'landmark-night-lanterns',
    group: 'landmarks',
    title: 'Night Lantern Glow (Badger)',
    description:
      'Midnight arrival at a delivery landmark with skier_badger verifying warm amber cabin windows, lantern glow pools, and cool moonlight contrast.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_badger',
    overlayMode: 'playing',
    clockElapsedRatio: 1.0,
    hideHud: true,
    seekFeature: 'delivery',
    targetDistanceOffsetM: -20,
    warmupSteps: [{ ticks: 16 }],
  },
  {
    id: 'landmark-bear-patrol',
    group: 'landmarks',
    title: 'Bear Patrol Encounter',
    description:
      'Approach to a patrolling alpine bear on Campaign Level 5 (Granite Gorge, creatures enabled) verifying bear silhouette, ground contact, and warning readability.',
    seed: 1882,
    gameMode: 'campaign',
    campaignLevel: 5,
    startStageId: 'granite-gorge',
    skierId: 'skier_gnome',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    seekFeature: 'bear',
    targetDistanceOffsetM: -18,
    warmupSteps: [{ ticks: 10 }],
  },

  // ── Time of Day (Day -> Violet Twilight -> Blue Hour -> Starry Midnight) ─
  {
    id: 'tod-day-00',
    group: 'tod',
    title: 'Time of Day: Bright Morning (0.00)',
    description:
      'Baseline daylight sky gradient, crisp shadows, and snow albedo at clockElapsedRatio 0.00 across Powder Bowl Meadow.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    blizzardEnabled: false,
    hideHud: true,
    warmupSteps: [{ ticks: 14 }],
  },
  {
    id: 'tod-dusk-22',
    group: 'tod',
    title: 'Time of Day: Early Dusk (0.22)',
    description:
      'First NIGHT_SKY_WAYPOINTS stop (0.22) blending sky horizon toward lavender-rose dusk and softening shadow snow into cool periwinkle.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.22,
    blizzardEnabled: false,
    hideHud: true,
    warmupSteps: [{ ticks: 14 }],
  },
  {
    id: 'tod-violet-44',
    group: 'tod',
    title: 'Time of Day: Violet Twilight (0.44)',
    description:
      'Mid-progression violet twilight waypoint (0.44) verifying indigo zenith, lilac horizon band, and readable foreground contrast.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.44,
    blizzardEnabled: false,
    hideHud: true,
    warmupSteps: [{ ticks: 14 }],
  },
  {
    id: 'tod-blue-hour-68',
    group: 'tod',
    title: 'Time of Day: Blue Hour (0.68)',
    description:
      'Deep cobalt blue hour waypoint (0.68) inspecting moonlight transition, fog harmony, and warm accent pop on skier gear.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.68,
    blizzardEnabled: false,
    hideHud: true,
    warmupSteps: [{ ticks: 14 }],
  },
  {
    id: 'tod-midnight-100',
    group: 'tod',
    title: 'Time of Day: Starry Midnight (1.00)',
    description:
      'Full starry midnight waypoint (1.00) inspecting deep navy sky dome, visible starfield, moonlight snow tint, and night readability.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'powder-bowl',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 1.0,
    blizzardEnabled: false,
    hideHud: true,
    warmupSteps: [{ ticks: 14 }],
  },

  // ── VFX ───────────────────────────────────────────────────────────────────
  {
    id: 'vfx-whiteout-opening-dawn',
    group: 'vfx',
    title: 'Whiteout Angels Dawn Blush',
    description:
      'Campaign chapter transition whiteout_angels during opening-dawn phase checking rosy horizon blush, softened fog veil, and angel-drop staging.',
    seed: DEFAULT_SEED,
    gameMode: 'campaign',
    campaignLevel: 2,
    startStageId: 'powder-bowl',
    skierId: 'skier_badger',
    overlayMode: 'playing',
    hideHud: false,
    triggerWhiteoutPhase: 'opening-dawn',
    warmupSteps: [{ ticks: 6 }],
  },
  {
    id: 'vfx-golden-glow-shockwave',
    group: 'vfx',
    title: 'Golden Glow Shockwave Aura',
    description:
      'Freshly triggered Golden Glow buff (5.0s) highlighting the expanding golden shockwave ring, halo luminance, and rider rim highlight.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'sunny-blue',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    goldenGlowSec: 5.0,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 36, steer: 0 },
    ],
  },
  {
    id: 'vfx-stumble-burst',
    group: 'vfx',
    title: 'Stumble Snow Burst & Guard',
    description:
      'Triggered stumble impact while skiing downhill verifying burst snow puffs, stumble wobble pose, and immediate visual readability.',
    seed: DEFAULT_SEED,
    gameMode: 'endless',
    startStageId: 'sunny-blue',
    skierId: 'skier_badger',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    hideHud: true,
    triggerStumble: true,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 48, steer: 0 },
    ],
  },

  // ── UI ────────────────────────────────────────────────────────────────────
  {
    id: 'ui-cover',
    group: 'ui',
    title: 'Storybook Cover Screen',
    description:
      'Default boot overlay (overlayMode cover) showing the closed illustrated storybook cover, leather clasp, title typography, and backdrop framing.',
    seed: DEFAULT_SEED,
    gameMode: 'campaign',
    campaignLevel: 1,
    startStageId: 'powder-bowl',
    skierId: 'skier_badger',
    overlayMode: 'cover',
    subpage: 'none',
    hideHud: false,
  },
  {
    id: 'ui-menu-book',
    group: 'ui',
    title: 'Open Book Menu (Desktop & Portrait)',
    description:
      'Open storybook menu spread (overlayMode start) across desktop and portrait viewports checking chapter stamps, skier cards, and Endless toggle.',
    viewports: ['desktop', 'portrait'],
    seed: DEFAULT_SEED,
    gameMode: 'campaign',
    campaignLevel: 1,
    startStageId: 'powder-bowl',
    skierId: 'skier_badger',
    overlayMode: 'start',
    subpage: 'none',
    hideHud: false,
  },
  {
    id: 'ui-help-spread',
    group: 'ui',
    title: 'Controls & Help Book Spread',
    description:
      'Open help subpage spread verifying mission/hazards illustrations, input control cards, typography hierarchy, and back tab alignment.',
    seed: DEFAULT_SEED,
    gameMode: 'campaign',
    campaignLevel: 1,
    startStageId: 'powder-bowl',
    skierId: 'skier_badger',
    overlayMode: 'start',
    subpage: 'help',
    hideHud: false,
  },
  {
    id: 'ui-settings-popover',
    group: 'ui',
    title: 'Settings Popover (Sound & Controls)',
    description:
      'Settings dialog opened from the main menu spread checking the Sound toggle row, steering mode controls, and modal alignment.',
    viewports: ['desktop', 'portrait'],
    seed: DEFAULT_SEED,
    gameMode: 'campaign',
    campaignLevel: 1,
    startStageId: 'powder-bowl',
    skierId: 'skier_badger',
    overlayMode: 'start',
    subpage: 'settings',
    hideHud: false,
  },
  {
    id: 'ui-gameplay-hud',
    group: 'ui',
    title: 'Active Gameplay HUD Bar',
    description:
      'Active campaign run showing the unified carved-wood parchment top bar (score, sunset progress bar, pause button) and clean playfield sightlines.',
    seed: DEFAULT_SEED,
    gameMode: 'campaign',
    campaignLevel: 1,
    startStageId: 'powder-bowl',
    skierId: 'skier_badger',
    overlayMode: 'playing',
    clockElapsedRatio: 0.18,
    telemetryVisible: false,
    hideHud: false,
    carriedPresentsCount: 4,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 130, steer: 0 },
    ],
  },
  {
    id: 'ui-pause-bookmark',
    group: 'ui',
    title: 'Frosted Pause Bookmark',
    description:
      'Paused state (overlayMode paused) displaying the translucent frosted scrim and hanging ribbon bookmark with chapter stamp, stats, and actions.',
    seed: DEFAULT_SEED,
    gameMode: 'campaign',
    campaignLevel: 1,
    startStageId: 'powder-bowl',
    skierId: 'skier_badger',
    overlayMode: 'paused',
    clockElapsedRatio: 0.28,
    hideHud: false,
    carriedPresentsCount: 3,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 48, steer: 0 },
    ],
  },
];

export function filterCaptureScenarios(
  filter: CaptureScenarioFilter = {},
  scenarios: readonly CaptureScenarioSpec[] = CAPTURE_SCENARIOS,
): readonly CaptureScenarioSpec[] {
  const idSet =
    filter.ids && filter.ids.length > 0
      ? new Set(filter.ids.map((id) => id.trim()).filter((id) => id.length > 0))
      : null;

  const groupSet = new Set<CaptureGroup>();
  if (filter.group) {
    groupSet.add(filter.group);
  }
  if (filter.groups) {
    for (const group of filter.groups) {
      groupSet.add(group);
    }
  }
  const hasGroupFilter = groupSet.size > 0;

  return scenarios.filter((scenario) => {
    if (idSet && !idSet.has(scenario.id)) {
      return false;
    }
    if (hasGroupFilter && !groupSet.has(scenario.group)) {
      return false;
    }
    return true;
  });
}
