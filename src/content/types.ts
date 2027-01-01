/**
 * Pure declarative content schemas for skigame.
 * Zero Three.js imports, zero DOM imports, zero simulation imports.
 */

export type PisteSurfaceType = 'packed' | 'powder' | 'ice';
export type SurfaceType = PisteSurfaceType | 'rock';

export type ProceduralVisualPreset =
  | 'pine'
  | 'boulder'
  | 'present'
  | 'ramp'
  | 'arch'
  | 'lantern'
  | 'skier'
  | 'bear'
  | 'child'
  | 'cabin'
  | 'sled'
  | 'shed'
  | 'fence'
  | 'prop';

export type VisualSpec =
  | {
      readonly kind: 'mesh';
      readonly modelId: string;
      readonly scale?: number;
      readonly yawOffset?: number;
      readonly outline?: boolean;
    }
  | {
      readonly kind: 'billboard';
      readonly atlasId: string;
      readonly frame: string;
      readonly width: number;
      readonly height: number;
      readonly outlineTint?: string;
    }
  | {
      readonly kind: 'procedural';
      readonly preset: ProceduralVisualPreset;
      readonly palette: readonly string[];
      readonly scale?: number;
      readonly variant?: string;
      readonly outline?: boolean;
    };

export interface StageNarrowPinchSpec {
  /** Target playable corridor half-width inside the pinch core (m), e.g. [4.5, 5.5]. */
  readonly minHalfWidth: readonly [min: number, max: number];
  /** Total along-trail span including entry and exit taper ramps (m), e.g. [90, 130]. */
  readonly spanM: readonly [min: number, max: number];
  /** Number of pinch zones rolled per eligible segment (1..2). */
  readonly countRange: readonly [min: number, max: number];
  /** Smooth taper ramp length on each end of the pinch (m). */
  readonly rampM: number;
}

export type TightTurnMotifKind =
  | 'sCurveChain'
  | 'sharpCorner'
  | 'compoundSwitchback'
  | 'sweeping';

export interface StageTightTurnsSpec {
  /** Relative motif selection weights (at least one weight must be > 0). */
  readonly motifWeights: Readonly<Partial<Record<TightTurnMotifKind, number>>>;
  /** Fraction of the geometric curvature ceiling SAFE_CURVATURE_RATIO / (hw + skirtWidth), in (0, 0.98]. */
  readonly peakClampFrac: readonly [min: number, max: number];
  /** Target single-side yaw swing (degrees) for alternating S-curve chains (peak-to-peak reversal is ~2x). */
  readonly sCurveSwingDeg: readonly [min: number, max: number];
  /** Number of alternating yaw peaks in an S-curve chain (e.g. [3, 5]). */
  readonly sCurveCountRange: readonly [min: number, max: number];
  /** Target continuous sweep angle (degrees) for a signature sharp corner (e.g. [60, 92]). */
  readonly sharpTurnDeg: readonly [min: number, max: number];
  /** Fraction of curvature retained inside narrowPinch spans (0..1; defaults to 0.72; non-tight stages retain 0.35). */
  readonly pinchCurvatureRetention?: number;
}

export interface StageTerrainProfile {
  /** Downhill slope pitch range in degrees (positive magnitudes, e.g. [10, 15]). */
  readonly pitchDeg: readonly [min: number, max: number];
  /** Spine horizontal curvature range, strictly clamped by |k| * (halfWidth + skirtWidth) <= 0.4. */
  readonly curveStrength: readonly [min: number, max: number];
  /** Playable corridor half-width range in meters. */
  readonly halfWidth: readonly [min: number, max: number];
  /** Optional localized very-narrow trail pinches on eligible open stretches. */
  readonly narrowPinch?: StageNarrowPinchSpec;
  /** Optional progressive tight-turn waveform configuration for narrow campaign stages. */
  readonly tightTurns?: StageTightTurnsSpec;
  /**
   * Outer flank envelope beyond halfWidth in meters, used by the spine curvature safety clamp
   * `|k| * (halfWidth + skirtWidth) <= 0.4` to guarantee smooth outer curves without foldover.
   */
  readonly skirtWidth: number;
  /** Subtle terrain bank angle factor into turns. */
  readonly bankingFactor: number;
  /** Bumpiness amplitude ratio (0..1). */
  readonly mogulDensity: number;
  /** Probability (0..1) of low-grip ice surface patches. */
  readonly icePatchChance: number;
  /** Probability (0..1) of deep-powder surface patches. */
  readonly powderPatchChance: number;
  /** Spatial frequency (cycles/meter) of downhill rollers/crests. */
  readonly rollerFrequency: number;
  /** Vertical amplitude (meters) of downhill rollers/crests. */
  readonly rollerAmplitude: number;
  /** Probability (0..1) of spawning authored ski jump ramps per candidate slot. */
  readonly rampChance: number;
  /** Probability (0..1) of spawning mid-trail slalom flag gates per candidate slot. */
  readonly slalomGateChance: number;
  /** Probability (0..1) of spawning gentle-slope tailwind speed-patch ribbons on open trails. */
  readonly speedPatchChance?: number;
}

export type WeatherPrecipitationStyle = 'sunny' | 'crisp' | 'blizzard';

export interface WeatherProfile {
  readonly id: string;
  /** Scales snow-volume instanced pool (0..250 base; whiteouts boost up to MAX_SNOW_PARTICLES). */
  readonly snowParticleCount: number;
  /** Lateral wind drift speed for falling snow particles (m/s). */
  readonly windLateral: number;
  /** Near fog start distance, clamped >= 65m for ~2.5s reaction window at peak speed. */
  readonly fogMinDist: number;
  /** Far fog distance in meters. */
  readonly fogMaxDist: number;
  /** Shared tint dim factor applied uniformly to 3D and 2.5D assets (0..1). */
  readonly blizzardDim: number;
  /** Duration range for weather pulses in seconds. */
  readonly durationRangeSec: readonly [min: number, max: number];
  /** Storybook precipitation style driving particle sprites, tint, flutter, streaks, and spindrift. */
  readonly precipitationStyle?: WeatherPrecipitationStyle;
}

export type LayoutPattern = 'scatter' | 'sequence' | 'staggered' | 'gate' | 'cluster';

export type PlacementBand = 'onPath' | 'slalom' | 'nearEdge' | 'middle' | 'offPiste';

export interface StageSpawnRule {
  readonly targetId: string;
  readonly weight: number;
  readonly pattern: LayoutPattern;
  readonly band: PlacementBand;
  readonly countRange: readonly [min: number, max: number];
  readonly spacingM: readonly [min: number, max: number];
  readonly minSafeClearanceM: number;
}

export interface StageCreatureRule {
  readonly creatureId: string;
  readonly weight: number;
  readonly band: PlacementBand;
  readonly spacingM: readonly [min: number, max: number];
  readonly maxPerSegment: number;
}

export interface StageDeliveryRule {
  readonly deliveryZoneId: string;
  readonly weight: number;
  readonly band: PlacementBand;
}

export interface StageRampRule {
  readonly rampId: string;
  readonly weight: number;
}

export type ScenerySpeciesKind =
  | 'pine_green'
  | 'pine_frosted'
  | 'snow_shrub'
  | 'alpine_rock'
  | 'rock_crag';

export type SceneryLayer = 'canopy' | 'ground';

export interface SceneryTierRule {
  readonly species: ScenerySpeciesKind;
  readonly layer: SceneryLayer;
  readonly minNormalY: number;
  readonly preferredNormalY: number;
  readonly normalYSpread: number;
  readonly minDistFromTrailM: number;
  readonly idealDistFromTrailM: number;
  readonly elevationBias: number;
  readonly baseWeight: number;
  readonly widthRange: readonly [min: number, max: number];
  readonly heightRange: readonly [min: number, max: number];
}

export type StageRockStyle = 'boulder' | 'spiky';

export interface StageSceneryConfig {
  readonly offPisteTreeDensity: number;
  readonly rockDensity: number;
  readonly shrubDensity: number;
  readonly frostedPineChance: number;
  readonly groundMinRadius: number;
  readonly canopyMinRadius: number;
  readonly rockStyle?: StageRockStyle;
  readonly tierRules?: readonly SceneryTierRule[];
}

export interface StagePalette {
  readonly skyTop: string;
  readonly skyBottom: string;
  readonly fogColor: string;
  readonly snowColor: string;
  readonly shadowSnowTint: string;
  readonly bankTint: string;
  readonly iceTint: string;
  readonly powderTint: string;
  readonly cliffColor: string;
  readonly chasmFloorColor?: string;
  readonly sunColor: string;
  readonly ambientColor: string;
  readonly biomeTint: string;
}

export interface BaseSideLandscapeSpec {
  readonly reliefScale: number;
  readonly transitionWidth: number;
  readonly noiseFrequency: number;
}

export type NonChasmLandscapeArchetype =
  | 'rollingHills'
  | 'alpineBowl'
  | 'canyonWalls'
  | 'terracedCliffs';

export type SideSpurTheme = 'treeHalfpipe' | 'powderGully';

export type CrevasseCrossingKind = 'bridge' | 'jump';
export type StageCrevasseCrossingPolicy = 'any' | 'bridgeOnly';
export type CrevasseBridgeStyle = 'suspension' | 'arch';

/**
 * Tier 1 — Mutually exclusive macro segment feature weights (pick at most 1 per segment).
 * Geometrically ineligible candidates (e.g. `sideSpur` when the only legal fork side is a
 * `chasm`, or `islandDivider` when disallowed) are filtered out *before* normalizing weights.
 */
export interface StageMacroFeatureWeights {
  readonly none?: number;
  readonly islandDivider?: number;
  readonly crevasse?: number;
  readonly sideSpur?: number;
  readonly halfpipe?: number;
}

export interface StageSideSpurThemeWeights {
  readonly treeHalfpipe?: number;
  readonly powderGully?: number;
}

export interface StageTerrainFeaturesSpec {
  /** Tier 1: Single mutually-exclusive weighted roll for the segment's headline macro feature. */
  readonly macroFeatureWeights?: StageMacroFeatureWeights;
  /** Relative theme weights when `sideSpur` wins the Tier 1 roll (`treeHalfpipe`, `powderGully`). */
  readonly sideSpurThemeWeights?: StageSideSpurThemeWeights;
  /** Tier 3 (additive, orthogonal): independent probability (0..1) of enabling banked outer-edge curve berms. */
  readonly bankedBermChance?: number;
  /** Optional crossing policy when crevasse wins Tier 1 ('any' allows bridge/jump per courier envelope; 'bridgeOnly' forces bridges). */
  readonly crevasseCrossing?: StageCrevasseCrossingPolicy;
}

export type TerrainExperimentSpec =
  | { readonly kind: 'halfpipe' }
  | { readonly kind: 'bankedBerm'; readonly forceCurveK?: number }
  | { readonly kind: 'terracedCliffs' }
  | {
      readonly kind: 'crevasse';
      readonly crossing?: CrevasseCrossingKind;
      readonly bridgeStyle?: CrevasseBridgeStyle;
      readonly offsetX?: number;
    }
  | {
      readonly kind: 'sideSpur';
      readonly spurTheme?: SideSpurTheme;
      readonly sideSign?: -1 | 1;
      readonly startInsideSpur?: boolean;
    };

export type SideLandscapeSpec =
  | (BaseSideLandscapeSpec & {
      readonly archetype: NonChasmLandscapeArchetype;
    })
  | (BaseSideLandscapeSpec & {
      readonly archetype: 'chasm';
      /** Vertical drop below nearest spine elevation triggering chasm wipeout recovery (m). */
      readonly chasmWipeoutDepth: number;
      /** Optional distance past piste edge where opposite chasm rim rises (m). */
      readonly farWallOffsetM?: number;
    });

export type LandscapeArchetype = SideLandscapeSpec['archetype'];

export interface LandscapeProfile {
  readonly left: SideLandscapeSpec;
  readonly right: SideLandscapeSpec;
}

export interface StageBadge {
  readonly shape: 'circle' | 'square' | 'diamond';
  readonly color: string;
  readonly label: string;
}

export interface StageLayoutConfig {
  readonly forkIntervalM: readonly [min: number, max: number];
  /** Optional standalone fallback divider probability when `terrainFeatures` is absent; live stages author `terrainFeatures.macroFeatureWeights.islandDivider`. */
  readonly islandDividerChance?: number;
  readonly deliveryCadenceM: readonly [min: number, max: number];
  readonly obstacles: readonly StageSpawnRule[];
  readonly presents: readonly StageSpawnRule[];
  readonly deliveryZones: readonly StageDeliveryRule[];
  readonly creatures: readonly StageCreatureRule[];
  readonly scenery: StageSceneryConfig;
  /** Optional weighted ramp presets for variable incline/launch angles (falls back to ski_ramp_standard). */
  readonly ramps?: readonly StageRampRule[];
}

export interface ChapterThemeDef {
  readonly id: string;
  readonly landscape: LandscapeProfile;
  readonly scenery: StageSceneryConfig;
  readonly palette?: Partial<StagePalette>;
  readonly weather?: Partial<WeatherProfile>;
}

export type OffPisteThemeDef = ChapterThemeDef;

export interface StageLandscapeOverride {
  readonly left?: SideLandscapeSpec;
  readonly right?: SideLandscapeSpec;
}

export interface StageLayoutOverride {
  readonly forkIntervalM?: readonly [min: number, max: number];
  readonly islandDividerChance?: number;
  readonly deliveryCadenceM?: readonly [min: number, max: number];
  readonly obstacles?: readonly StageSpawnRule[];
  readonly presents?: readonly StageSpawnRule[];
  readonly deliveryZones?: readonly StageDeliveryRule[];
  readonly creatures?: readonly StageCreatureRule[];
  readonly scenery?: Partial<StageSceneryConfig>;
  readonly ramps?: readonly StageRampRule[];
}

export interface StageDerivationSpec {
  readonly id: string;
  readonly name: string;
  readonly shortName: string;
  readonly subtitle?: string;
  readonly difficulty?: StageDef['difficulty'];
  readonly pacingRole?: StageDef['pacingRole'];
  readonly badge?: StageBadge;
  readonly forkTargets: readonly string[];
  /** Optional reusable chapter theme preset (landscape, scenery, and optional palette/weather) applied before explicit overrides. */
  readonly chapterTheme?: ChapterThemeDef;
  /** Optional legacy alias for `chapterTheme`. */
  readonly offPisteTheme?: OffPisteThemeDef;
  readonly terrain?: Partial<StageTerrainProfile>;
  readonly landscape?: StageLandscapeOverride;
  readonly weather?: Partial<WeatherProfile>;
  readonly palette?: Partial<StagePalette>;
  readonly layout?: StageLayoutOverride;
  /** Explicitly pass `null` to clear inherited `terrainFeatures`. */
  readonly terrainFeatures?: StageTerrainFeaturesSpec | null;
}

export interface StageDef {
  readonly id: string;
  /** Canonical base stage ID for single-level derived stages; omitted on base stages. */
  readonly baseStageId?: string;
  readonly name: string;
  readonly shortName: string;
  readonly subtitle: string;
  readonly difficulty: 'green' | 'blue' | 'black';
  readonly pacingRole: 'breather' | 'intense';
  readonly badge: StageBadge;
  readonly terrain: StageTerrainProfile;
  readonly landscape: LandscapeProfile;
  readonly weather: WeatherProfile;
  readonly palette: StagePalette;
  readonly layout: StageLayoutConfig;
  readonly terrainFeatures?: StageTerrainFeaturesSpec;
  readonly forkTargets: readonly string[];
}

export type HazardImpactEffect = 'wipeout' | 'stumble' | 'slow' | 'launch';

export type HazardPlacementRole = 'framing_tree' | 'low_stumble' | 'large_blocker';
export type HazardRenderPool = 'tree_billboard' | 'rock_mesh';
export type HazardRockSize = 'small' | 'large';
export type HazardYawMode = 'free' | 'trail_aligned';

export interface HazardCameraBounds {
  readonly radius: number;
  readonly height: number;
  readonly topMarginM?: number;
  readonly scaleMode?: 'instance' | 'fixed';
}

export interface HazardDef {
  readonly id: string;
  readonly name: string;
  readonly visual: VisualSpec;
  readonly collider: {
    readonly shape: 'cylinder' | 'box';
    readonly radius: number;
    /** Skier clears cleanly when (posY - groundY) > height. */
    readonly height: number;
  };
  /** Optional visual sightline envelope for CameraRig when mesh/sprite exceeds the collider. */
  readonly cameraBounds?: HazardCameraBounds;
  readonly impact: {
    readonly effect: HazardImpactEffect;
    readonly presentsDropped: number | 'all';
    readonly speedRetention: number;
  };
  /** True for static wipeout hazards that must respect safeX +/- 2.5m and post-brow clearance. */
  readonly lethal: boolean;
  /** Optional declarative placement role for layout queries (e.g. framing pines, halfpipe fallback boulders). */
  readonly placementRole?: HazardPlacementRole;
  /** Optional render pool routing trait ('tree_billboard' vs. 'rock_mesh'). */
  readonly renderPool?: HazardRenderPool;
  /** Optional rock archetype sizing trait for 'rock_mesh' hazards. */
  readonly rockSize?: HazardRockSize;
  /** Optional placement yaw policy ('free' random spin vs. 'trail_aligned'). */
  readonly yawMode?: HazardYawMode;
  /** Optional contact shadow radius multiplier relative to collider radius. */
  readonly shadowRadiusMult?: number;
}

export type RampTier = 'gentle' | 'standard' | 'steep';

export interface RampDef {
  readonly id: string;
  readonly name: string;
  readonly tier: RampTier;
  readonly visual: VisualSpec;
  readonly width: number;
  readonly length: number;
  readonly height: number;
  readonly lipPitchBoostDeg: number;
  /** Downstream safe clearance window (m) kept free of lethal hazards beyond ramp s. */
  readonly landingClearanceM?: number;
  /** Optional aerial arc cruise-speed multiplier for placing floating gift arcs. */
  readonly aerialSpeedMult?: number;
  /** Optional probability of upgrading the apex gift in a default aerial arc to deluxe tier. */
  readonly aerialDeluxeApexChance?: number;
  /** Whether landing from this ramp triggers a lethal-free PeakFade cushion. */
  readonly triggersPeakFadeCushion?: boolean;
}

export type CreatureRole = 'patrol';

export type CreatureBehaviorConfig = {
  readonly type: 'bearPatrol';
  readonly crossSpeed: number;
  readonly lungeRadius: number;
  readonly telegraphSec: number;
};

export interface CreatureDef extends HazardDef {
  readonly role?: CreatureRole;
  readonly behavior: CreatureBehaviorConfig;
  readonly telegraph: {
    readonly soundId: string;
    readonly warningRange: number;
    readonly glowEyeColor?: string;
    readonly showEdgeIndicator?: boolean;
  };
}

export type PresentTier = 'common' | 'uncommon' | 'classic' | 'rare' | 'deluxe';

export interface PresentMotionSpec {
  /** Base hover height above the snow surface in meters (0 = resting on snow). */
  readonly hoverHeightM: number;
  /** Vertical bobbing amplitude in meters (0 = stationary). */
  readonly bobAmplitudeM: number;
  /** Vertical bobbing angular frequency in rad/s (0 = stationary). */
  readonly bobSpeedRad: number;
  /** Y-axis spin angular velocity in rad/s (0 = no spin). */
  readonly spinSpeedRad: number;
  /** Whether the present tilts to match local snow slope normal when stationary. */
  readonly alignToSlope: boolean;
}

export interface PresentEffectSpec {
  /** Optional Fresnel rim glow hex color (Tier 4 icy-blue, Tier 5 subtle warm gold). */
  readonly rimGlowColor?: string;
  /** Fresnel rim glow intensity multiplier (0 = none). */
  readonly rimGlowIntensity: number;
  /** Camera-facing golden halo aura (Tier 5 Deluxe). */
  readonly hasGoldenHalo: boolean;
  /** Rising golden sparkle particles (Tier 5 Deluxe). */
  readonly hasRisingSparkles: boolean;
}

export interface PresentDef {
  readonly id: string;
  readonly name: string;
  readonly tier: PresentTier;
  readonly tierRank: 1 | 2 | 3 | 4 | 5;
  readonly visual: VisualSpec;
  /** Base points locked on pickup (doubled to 2x while Golden Glow is active). */
  readonly basePoints: number;
  /** Whole-second base daylight bonus locked on pickup and awarded on delivery. */
  readonly timeBonusSec: number;
  /** Slots occupied on the skier's backpack stack. */
  readonly bagWeight: number;
  /** Generous magnetic pickup radius in meters. */
  readonly pickupRadius: number;
  /** Fog-piercing ribbon/aura tint. */
  readonly glowColor: string;
  /** World-space bobbing, spinning, and slope-alignment behavior. */
  readonly motion: PresentMotionSpec;
  /** Visual rim-glow and particle effect flags. */
  readonly effects: PresentEffectSpec;
}

export type LandmarkYawPolicy = 'none' | 'faceTrail' | number;

/**
 * Resolves the final world Y-rotation (radians around +Y, 0 facing -Z) for a trailside landmark
 * so visual geometry and physics colliders always share identical orientation.
 */
export function resolveLandmarkWorldYaw(
  baseYawRad: number,
  lateralX: number,
  policy: LandmarkYawPolicy = 'none',
  meshYawOffset?: number,
): number {
  if (policy === 'faceTrail') {
    return baseYawRad + (lateralX < 0 ? Math.PI * 0.35 : -Math.PI * 0.35);
  }
  if (typeof policy === 'number') {
    return baseYawRad + policy;
  }
  if (meshYawOffset !== undefined) {
    return baseYawRad + meshYawOffset;
  }
  return baseYawRad;
}

export interface LandmarkColliderSpec {
  readonly id: string;
  readonly shape: 'box';
  readonly halfWidth: number;
  readonly halfDepth: number;
  readonly height: number;
  readonly skirtDepth?: number;
  readonly offsetX?: number;
  readonly offsetZ?: number;
  /** Recovery mode on impact (defaults to 'safeX' helicopter airlift for cabins). */
  readonly recoveryMode?: 'local' | 'safeX';
  /** Whether CameraRig should lift vertically over this structure (defaults to true). */
  readonly cameraLiftOver?: boolean;
  readonly impact: {
    readonly effect: 'wipeout' | 'stumble';
    readonly presentsDropped: number | 'all';
    readonly speedRetention: number;
  };
}

export interface LandmarkVisualOption {
  readonly visual: VisualSpec;
  readonly weight: number;
  readonly clearanceRadius?: number;
  readonly lateralOffsetM?: number;
  readonly yawPolicy?: LandmarkYawPolicy;
  readonly collider?: LandmarkColliderSpec;
}

export type DeliveryZoneRole = 'trailside' | 'goal_plaza';

export interface DeliveryZoneDef {
  readonly id: string;
  readonly name: string;
  readonly role?: DeliveryZoneRole;
  readonly maxAcceptCount: number | 'all';
  /** Generous auto-toss trigger radius in meters (~7m). */
  readonly deliveryRadius: number;
  /** Elongated trigger length along the trail in meters (~16m). */
  readonly deliveryLength: number;
  readonly childVisuals: readonly VisualSpec[];
  readonly landmarkVisual: VisualSpec;
  readonly landmarkYawPolicy?: LandmarkYawPolicy;
  readonly landmarkCollider?: LandmarkColliderSpec;
  readonly landmarkVisualPool?: readonly LandmarkVisualOption[];
  readonly requiredSceneryId?: string;
}

export type SkierPerk =
  | { readonly type: 'pickupMagnet'; readonly value: number }
  | { readonly type: 'stumbleGuard'; readonly value: number }
  | { readonly type: 'airBoost'; readonly value: number }
  | { readonly type: 'powderFloat'; readonly value: number }
  | { readonly type: 'iceGrip'; readonly value: number }
  /** Flat whole seconds added to the sunset clock per delivered gift. */
  | { readonly type: 'daylightClock'; readonly value: number };

export type SkierSkillTier = 'Novice' | 'Intermediate' | 'Expert' | 'Master';

export interface SkierHandlingProfile {
  /** Scales snow, aerodynamic, and airborne drag (1.0 = Fox baseline; lower glides and accelerates faster). */
  readonly dragScale: number;
  /** Scales grounded ski yaw agility, decoupled from edge grip (1.0 = baseline). */
  readonly turnRate: number;
  /** Scales clean-carve lateral grip ceiling and breakaway skid bite (1.0 = Fox baseline). */
  readonly edgeGrip: number;
  /** Controls speed scrubbed when carving across the fall line. */
  readonly carveScrub: number;
  /** Straight-line tuck speed bonus (m/s); proportionally drives tuck aero drag and acceleration surge. */
  readonly tuckBoost: number;
  readonly pickupRadiusScale: number;
  readonly deliveryRadiusScale: number;
  readonly highSpeedRadiusScale?: number;
  readonly highSpeedRadiusStartMps?: number;
  readonly highSpeedRadiusFullMps?: number;
}

export type ForkContractKind =
  | 'big_air'
  | 'safe_breather'
  | 'express_cut';

export interface ForkContractInfo {
  readonly kind: ForkContractKind;
  readonly label: string;
  readonly steepnessPip: 1 | 2 | 3;
  readonly curvesPip: 1 | 2 | 3;
  readonly stuntsPip: 1 | 2 | 3;
}

export type ChapterPhase = 'opening' | 'escalation' | 'climax' | 'finale';

export type MacroFeatureKind =
  | 'none'
  | 'islandDivider'
  | 'crevasse'
  | 'sideSpur'
  | 'halfpipe';

export type MicroSetpieceKind =
  | 'berm_apex_ribbon'
  | 'slalom_kicker_combo'
  | 'crevasse_vista_sprint'
  | 'twin_lane_cabin'
  | 'forest_slalom_weave';

export interface SkierDef {
  readonly id: string;
  readonly name: string;
  readonly selectable: boolean;
  readonly skillTier: SkierSkillTier;
  readonly tagline: string;
  readonly visual: VisualSpec;
  readonly stats: {
    readonly minSpeed: number;
    readonly maxSpeed: number;
    readonly presentCapacity: number;
    readonly wipeoutRecoverySec: number;
    readonly invulnerableSec: number;
    readonly collisionRadius: number;
    readonly skierHeight: number;
  };
  readonly handling: SkierHandlingProfile;
  readonly perk?: SkierPerk;
}
