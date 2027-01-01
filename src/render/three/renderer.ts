import * as THREE from 'three';
import { DEFAULT_SKIER_ID } from '../../content/characters';
import {
  DEFAULT_VISIBILITY_TUNING,
  resolveActiveCameraFraming,
  type VisibilityTuning,
} from '../../content/visibilityTuning';
import type { EventBus, Unsubscribe } from '../../core/eventBus';
import { clampFinite, damp, finiteOr } from '../../core/math';
import type { Profiler } from '../../core/profiler';
import type { ReadonlySimState, SimEvents } from '../../sim/contracts';
import { BackpackStack } from './backpackStack';
import { createBillboardQuadGeometry, createCylindricalBillboardMaterial } from './billboardMaterial';
import { computeVerticalFovDeg, syncPerspectiveCamera } from './cameraSync';
import { CarveSprayVfx } from './carveSprayVfx';
import {
  ClipmapDataStore,
  DEFAULT_CLIPMAP_STREAM_BUDGET_MS,
} from './clipmapDataStore';
import { ContactShadows, DeliveryChildPlacementCache } from './contactShadows';
import { DebugOverlay3D } from './debugOverlay';
import { DeliveryZoneGlows } from './deliveryZoneGlows';
import { GoalSpectatorPlacementCache } from './goalSpectatorsCache';
import { GoalVillageRailings } from './goalVillageRailings';
import { GoldenGlowShockwaveVfx } from './goldenGlowShockwaveVfx';
import {
  GraphicsTracker,
  type GraphicsTrackerStats,
  type LeakReport,
} from './graphicsTracker';
import { GraphicsUtils } from './graphicsUtils';
import { InstancePools } from './instancePools';
import { LandmarkStreamer } from './landmarkStreamer';
import { createProceduralMeshAssets } from './meshFactory';
import {
  createPresentModelAssets,
  type PresentModelAssets,
} from './models/presentModels';
import { createSmoothOutlineMaterial, syncOutlineMaterialForAspect } from './outlineShader';
import { SceneryCellStreamer } from './sceneryCellStreamer';
import { RescueHelicopter } from './rescueHelicopter';
import { SkierRig } from './skierRig';
import { SkiTracks } from './skiTracks';
import { SkyDome } from './skyDome';
import { SnowVfx } from './snowVfx';
import { SpeedPatchRibbons } from './speedPatchRibbons';
import { StumbleBurstVfx } from './stumbleBurstVfx';
import { TransitionAngels } from './transitionAngels';
import { WhiteoutStormVfx } from './whiteoutStormVfx';
import { createCartoonSpriteAtlasTexture } from './spriteAtlas';
import { createCharacterSpriteAtlasTexture } from './characterSpriteAtlas';
import { TerrainClipmap } from './terrainClipmap';
import {
  bindClipmapStoreToMaterial,
  createSharedToonMaterials,
  NOISE_ORIGIN_MOD_PERIOD,
  positiveMod,
  type SharedLightingUniforms,
  type SharedToonMaterials,
} from './toonMaterials';
import { TossedPresents } from './tossedPresents';

export const CAMERA_NEAR_M = 0.25;
export const CAMERA_FAR_M = 750;
export const DEFAULT_TERRAIN_STREAM_BUDGET_MS = 5;

const SHADOW_MAP_SIZE = 1024;
const SHADOW_HALF_WIDTH_M = 36;
const SHADOW_HALF_HEIGHT_M = 44;
const SHADOW_FORWARD_BIAS_M = 22;
const SHADOW_VERTICAL_BIAS_M = -6;
const SHADOW_LIGHT_DISTANCE_M = 110;
const SHADOW_CAMERA_NEAR_M = 10;
const SHADOW_CAMERA_FAR_M = 260;
const SHADOW_TEXEL_WORLD_X = (SHADOW_HALF_WIDTH_M * 2) / SHADOW_MAP_SIZE;
const SHADOW_TEXEL_WORLD_Y = (SHADOW_HALF_HEIGHT_M * 2) / SHADOW_MAP_SIZE;

// Fixed orthonormal light-camera basis matching THREE.Object3D.lookAt with up = (0, 1, 0)
const _sunLen = Math.hypot(64, 54, -36);
const LIGHT_BACK_X = 64 / _sunLen;
const LIGHT_BACK_Y = 54 / _sunLen;
const LIGHT_BACK_Z = -36 / _sunLen;
// lightRight = normalize(cross((0, 1, 0), lightBack)) = normalize(lightBack.z, 0, -lightBack.x)
const _rightLen = Math.hypot(LIGHT_BACK_Z, LIGHT_BACK_X);
const LIGHT_RIGHT_X = LIGHT_BACK_Z / _rightLen;
const LIGHT_RIGHT_Y = 0;
const LIGHT_RIGHT_Z = -LIGHT_BACK_X / _rightLen;
// lightUp = cross(lightBack, lightRight)
const LIGHT_UP_X = LIGHT_BACK_Y * LIGHT_RIGHT_Z - LIGHT_BACK_Z * LIGHT_RIGHT_Y;
const LIGHT_UP_Y = LIGHT_BACK_Z * LIGHT_RIGHT_X - LIGHT_BACK_X * LIGHT_RIGHT_Z;
const LIGHT_UP_Z = LIGHT_BACK_X * LIGHT_RIGHT_Y - LIGHT_BACK_Y * LIGHT_RIGHT_X;

export function sanitizeViewportDim(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.max(1, value) : fallback;
}

export interface ThreeRendererOptions {
  readonly maxPixelRatio?: number;
  readonly initialWidth?: number;
  readonly initialHeight?: number;
  readonly headless?: boolean;
  readonly nowSec?: () => number;
  readonly nowMs?: () => number;
  readonly assetWaiter?: (modelId: string) => Promise<void> | null;
  /**
   * Optional visibility tuning bundle for rendering subsystems (`portraitFov`, `characterScale`,
   * `outline`). Note: `SkiSimulationOptions.cameraFraming` is authoritative for `CameraRig` in
   * simulation; `ThreeRenderer` only reads `visibilityTuning.cameraFraming` for initial
   * pre-`sync()` camera setup.
   */
  readonly visibilityTuning?: VisibilityTuning;
}

export interface ThreeRendererStats {
  readonly graphics: GraphicsTrackerStats;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly geometries: number;
  readonly textures: number;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly pixelRatio: number;
  readonly antialias: boolean;
  readonly activeChunks: number;
  readonly queuedChunks: number;
  readonly contextLost: boolean;
}

/**
 * Facade for the mixed 3D low-poly toon + 2.5D cylindrical billboard + 1-draw-call CDLOD
 * clipmap Three.js renderer. Reads `ReadonlySimState` and subscribes to `EventBus<SimEvents>`
 * without mutating simulation state.
 */
export class ThreeRenderer {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly tracker: GraphicsTracker;
  readonly gfx: GraphicsUtils;
  readonly clipmapStore: ClipmapDataStore;
  readonly terrainClipmap: TerrainClipmap;
  readonly sceneryStreamer: SceneryCellStreamer;
  readonly landmarkStreamer: LandmarkStreamer;
  readonly skyDome: SkyDome;
  readonly carveSprayVfx: CarveSprayVfx;
  readonly stumbleBurstVfx: StumbleBurstVfx;
  readonly goldenGlowShockwaveVfx: GoldenGlowShockwaveVfx;
  readonly rescueHelicopter: RescueHelicopter;
  readonly transitionAngels: TransitionAngels;
  readonly whiteoutStormVfx: WhiteoutStormVfx;
  readonly speedPatchRibbons: SpeedPatchRibbons;
  readonly deliveryZoneGlows: DeliveryZoneGlows;
  readonly dirLight: THREE.DirectionalLight;

  private readonly nowMs: () => number;
  private readonly container: HTMLElement | null;
  private readonly profiler: Profiler | undefined;
  private readonly maxPixelRatio: number;
  private readonly renderer: THREE.WebGLRenderer | null;
  private readonly antialiasEnabled: boolean;

  private readonly sharedMaterials: SharedToonMaterials;
  private readonly outlineMaterial: THREE.ShaderMaterial;
  private readonly billboardAtlas: THREE.Texture;
  private readonly billboardMaterial: THREE.MeshBasicMaterial;
  private readonly characterBillboardAtlas: THREE.Texture;
  private readonly characterBillboardMaterial: THREE.MeshBasicMaterial;

  private readonly hemiLight: THREE.HemisphereLight;
  private readonly presentAssets: PresentModelAssets;
  private readonly skierRig: SkierRig;
  private readonly backpackStack: BackpackStack;
  private readonly instancePools: InstancePools;
  private readonly tossedPresents: TossedPresents;
  private readonly deliveryChildCache = new DeliveryChildPlacementCache();
  private readonly goalSpectatorCache = new GoalSpectatorPlacementCache();
  private readonly goalVillageRailings: GoalVillageRailings;
  private readonly contactShadows: ContactShadows;
  private readonly skiTracks: SkiTracks;
  private readonly snowVfx: SnowVfx;
  private readonly debugOverlay: DebugOverlay3D;

  private readonly unsubscribers: Unsubscribe[] = [];
  private readonly visibilityTuning: VisibilityTuning;
  private viewportWidth: number;
  private viewportHeight: number;
  private aspect: number;
  private readonly _projScratch = new THREE.Vector3();
  private lastMinHFovDeg: number;
  private lastSpeedFovBoostDeg = 0;
  private lastRebaseCount = 0;
  private lastOriginOffsetX = 0;
  private lastOriginOffsetY = 0;
  private lastOriginOffsetZ = 0;
  private lastTickCount = -1;
  private lastWorldGeneration = -1;
  private lastActiveStageId = '';
  private lastRootSegmentSeed = -1;
  private smokeClockSec = 0;
  private bagFullBlend = 0;
  private contextLost = false;
  private disposed = false;
  private cameraOverrideActive = false;
  private readonly savedCameraPos = new THREE.Vector3();
  private readonly savedCameraQuat = new THREE.Quaternion();
  private readonly cameraOverride = {
    posX: 0,
    posY: 0,
    posZ: 0,
    lookAtX: 0,
    lookAtY: 0,
    lookAtZ: 0,
    fovDeg: null as number | null,
  };

  private readonly onContextLost = (e: Event): void => {
    e.preventDefault();
    this.contextLost = true;
  };

  private readonly onContextRestored = (): void => {
    this.contextLost = false;
    this.handleContextRestored();
  };

  constructor(
    container: HTMLElement | null,
    eventBus: EventBus<SimEvents>,
    profiler?: Profiler,
    options: ThreeRendererOptions = {},
  ) {
    this.container = container;
    this.profiler = profiler;
    this.nowMs = options.nowMs ?? (() => performance.now());
    this.maxPixelRatio = options.maxPixelRatio ?? 2;
    this.visibilityTuning = options.visibilityTuning ?? DEFAULT_VISIBILITY_TUNING;
    this.lastMinHFovDeg = resolveActiveCameraFraming(
      this.visibilityTuning.cameraFraming,
    ).minHorizontalFovDeg;

    this.viewportWidth = sanitizeViewportDim(options.initialWidth ?? container?.clientWidth, 1280);
    this.viewportHeight = sanitizeViewportDim(options.initialHeight ?? container?.clientHeight, 720);
    this.aspect = this.viewportWidth / this.viewportHeight;

    this.tracker = new GraphicsTracker({ nowSec: options.nowSec });
    this.gfx = new GraphicsUtils(this.tracker);
    this.scene = new THREE.Scene();

    const initialVfov = computeVerticalFovDeg(
      this.lastMinHFovDeg,
      0,
      this.aspect,
      this.visibilityTuning.portraitFov,
    );
    this.camera = new THREE.PerspectiveCamera(initialVfov, this.aspect, CAMERA_NEAR_M, CAMERA_FAR_M);

    const canCreateWebGL =
      !options.headless && container !== null && typeof document !== 'undefined';

    if (canCreateWebGL) {
      this.renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance',
      });
      const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
      this.renderer.setPixelRatio(Math.min(dpr, this.maxPixelRatio));
      this.renderer.setSize(this.viewportWidth, this.viewportHeight, false);
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.NoToneMapping;
      // Three.js's built-in 16-tap PCFSoftShadowMap is overridden with a 4-tap 2x2 bilinear PCF
      // filter in toonMaterials.ts to keep smooth shadow edges at 4x lower texture bandwidth.
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.renderer.shadowMap.autoUpdate = true;

      const canvas = this.renderer.domElement;
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.display = 'block';
      container.appendChild(canvas);

      canvas.addEventListener('webglcontextlost', this.onContextLost, false);
      canvas.addEventListener('webglcontextrestored', this.onContextRestored, false);
    } else {
      this.renderer = null;
    }

    this.antialiasEnabled = Boolean(this.renderer?.getContextAttributes()?.antialias === true);
    const antialiasEnabled = this.antialiasEnabled;

    // Lighting + 1024x1024 texel-snapped soft directional shadow camera
    this.hemiLight = new THREE.HemisphereLight('#bce0fd', '#72a3d4', 0.85);
    this.dirLight = new THREE.DirectionalLight('#fff6d6', 1.15);
    this.dirLight.position.set(
      LIGHT_BACK_X * SHADOW_LIGHT_DISTANCE_M,
      LIGHT_BACK_Y * SHADOW_LIGHT_DISTANCE_M,
      LIGHT_BACK_Z * SHADOW_LIGHT_DISTANCE_M,
    );
    this.dirLight.castShadow = true;
    this.dirLight.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    this.dirLight.shadow.intensity = 0.78;
    // Calibrated for the 1024x1024 2x2 PCF frustum (72m x 88m, 250m depth): clears grazing
    // self-shadow acne striping on pitched snow aprons without detaching skier/prop shadows.
    this.dirLight.shadow.bias = -0.0012;
    this.dirLight.shadow.normalBias = 0.15;
    this.dirLight.shadow.camera.left = -SHADOW_HALF_WIDTH_M;
    this.dirLight.shadow.camera.right = SHADOW_HALF_WIDTH_M;
    this.dirLight.shadow.camera.top = SHADOW_HALF_HEIGHT_M;
    this.dirLight.shadow.camera.bottom = -SHADOW_HALF_HEIGHT_M;
    this.dirLight.shadow.camera.near = SHADOW_CAMERA_NEAR_M;
    this.dirLight.shadow.camera.far = SHADOW_CAMERA_FAR_M;
    this.dirLight.shadow.camera.updateProjectionMatrix();
    this.scene.add(this.hemiLight, this.dirLight, this.dirLight.target);

    // Shared Materials & Assets
    this.sharedMaterials = createSharedToonMaterials(this.gfx);
    this.outlineMaterial = createSmoothOutlineMaterial(this.gfx);
    syncOutlineMaterialForAspect(
      this.outlineMaterial,
      this.aspect,
      this.visibilityTuning.outline,
    );
    this.billboardAtlas = createCartoonSpriteAtlasTexture(this.gfx);
    this.billboardMaterial = createCylindricalBillboardMaterial(
      this.gfx,
      this.billboardAtlas,
      this.sharedMaterials.sharedUniforms,
      antialiasEnabled,
    );
    this.characterBillboardAtlas = createCharacterSpriteAtlasTexture(this.gfx);
    this.characterBillboardMaterial = createCylindricalBillboardMaterial(
      this.gfx,
      this.characterBillboardAtlas,
      this.sharedMaterials.sharedUniforms,
      antialiasEnabled,
      'CharacterBillboardMaterial',
    );

    const meshAssets = createProceduralMeshAssets(this.gfx);
    this.presentAssets = createPresentModelAssets(this.gfx, this.sharedMaterials);
    const billboardQuadGeo = createBillboardQuadGeometry(this.gfx);

    // 1-Draw-Call Instanced CDLOD Clipmap + Decoupled SceneryCellStreamer
    this.clipmapStore = new ClipmapDataStore(this.gfx, { nowMs: options.nowMs });
    bindClipmapStoreToMaterial(this.gfx, this.sharedMaterials, this.clipmapStore);
    this.terrainClipmap = new TerrainClipmap(
      this.gfx,
      this.sharedMaterials.terrainMaterial,
      this.sharedMaterials.clipmapUniforms,
    );
    this.scene.add(this.terrainClipmap.mesh);

    this.sceneryStreamer = new SceneryCellStreamer({ nowMs: options.nowMs });

    this.landmarkStreamer = new LandmarkStreamer(this.gfx, this.sharedMaterials, meshAssets, {
      assetWaiter: options.assetWaiter,
      outlineMaterial: this.outlineMaterial,
    });
    this.scene.add(this.landmarkStreamer.rootGroup);

    this.goalVillageRailings = new GoalVillageRailings(
      this.gfx,
      this.sharedMaterials,
      this.outlineMaterial,
    );
    this.scene.add(this.goalVillageRailings.rootGroup);

    this.instancePools = new InstancePools(
      this.gfx,
      this.sharedMaterials,
      this.outlineMaterial,
      this.billboardMaterial,
      billboardQuadGeo,
      meshAssets,
      this.characterBillboardMaterial,
      this.visibilityTuning.characterScale,
      undefined,
      this.presentAssets,
    );
    this.instancePools.syncOutlineAspect(this.aspect, this.visibilityTuning.outline);
    this.scene.add(this.instancePools.rootGroup);

    this.skierRig = new SkierRig(
      this.gfx,
      this.sharedMaterials,
      this.outlineMaterial,
      DEFAULT_SKIER_ID,
      this.visibilityTuning.characterScale,
    );
    this.scene.add(this.skierRig.rootGroup);

    this.backpackStack = new BackpackStack(
      this.gfx,
      this.sharedMaterials,
      this.presentAssets,
      this.skierRig.backpackAnchor,
    );

    this.tossedPresents = new TossedPresents(
      this.gfx,
      this.sharedMaterials,
      this.presentAssets,
    );
    this.scene.add(this.tossedPresents.rootGroup);

    this.contactShadows = new ContactShadows(
      this.gfx,
      this.visibilityTuning.characterScale,
    );
    this.scene.add(this.contactShadows.instancedMesh);

    this.skiTracks = new SkiTracks(
      this.gfx,
      512,
      this.visibilityTuning.characterScale,
      this.sharedMaterials.sharedUniforms,
    );
    this.scene.add(this.skiTracks.mesh);

    this.speedPatchRibbons = new SpeedPatchRibbons(
      this.gfx,
      this.sharedMaterials.sharedUniforms,
    );
    this.scene.add(this.speedPatchRibbons.mesh);

    this.deliveryZoneGlows = new DeliveryZoneGlows(
      this.gfx,
      this.sharedMaterials.sharedUniforms,
    );
    this.scene.add(this.deliveryZoneGlows.mesh);

    this.snowVfx = new SnowVfx(
      this.gfx,
      this.scene,
      this.dirLight,
      this.hemiLight,
      this.sharedMaterials.sharedUniforms,
      this.clipmapStore,
    );

    this.skyDome = new SkyDome(this.gfx, this.scene);
    this.rescueHelicopter = new RescueHelicopter(
      this.gfx,
      this.sharedMaterials,
      this.outlineMaterial,
    );
    this.scene.add(this.rescueHelicopter.rootGroup, this.rescueHelicopter.fxMesh);
    this.carveSprayVfx = new CarveSprayVfx(
      this.gfx,
      this.scene,
      this.visibilityTuning.characterScale,
    );
    this.stumbleBurstVfx = new StumbleBurstVfx(this.gfx);
    this.scene.add(this.stumbleBurstVfx.rootGroup);
    this.goldenGlowShockwaveVfx = new GoldenGlowShockwaveVfx(this.gfx);
    this.scene.add(this.goldenGlowShockwaveVfx.rootGroup);
    this.transitionAngels = new TransitionAngels(
      this.gfx,
      this.sharedMaterials.sharedUniforms,
    );
    this.scene.add(this.transitionAngels.rootGroup, this.transitionAngels.fxMesh);
    this.whiteoutStormVfx = new WhiteoutStormVfx(this.gfx);
    this.scene.add(this.whiteoutStormVfx.overlayMesh);

    this.debugOverlay = new DebugOverlay3D(this.gfx);
    this.scene.add(this.debugOverlay.rootGroup);

    // Subscribe to simulation events (read-only reaction)
    this.unsubscribers.push(
      eventBus.on('WORLD_REBASED', (ev) => {
        if (ev.rebaseCount > this.lastRebaseCount) {
          this.applyWorldRebase(
            ev.rebaseCount,
            ev.totalOffsetX,
            ev.totalOffsetY,
            ev.totalOffsetZ,
          );
        }
      }),
      eventBus.on('PRESENT_PICKED_UP', (ev) => {
        this.backpackStack.triggerPickupPop(ev.carriedCount - 1);
      }),
      eventBus.on('PRESENT_PICKUP_BLOCKED', (ev) => {
        const heading = this.skierRig.rootGroup.rotation.y;
        const rightX = Math.cos(heading);
        const rightZ = -Math.sin(heading);
        const sideDot = ev.deflectDirX * rightX + ev.deflectDirZ * rightZ;
        this.backpackStack.triggerFullBump(sideDot >= 0 ? -1 : 1);
        this.carveSprayVfx.triggerPresentBumpPuff(
          ev.worldX,
          ev.worldY,
          ev.worldZ,
          ev.deflectDirX,
          ev.deflectDirZ,
          this.sharedMaterials.sharedUniforms.uBlizzardDim.value,
        );
      }),
      eventBus.on('PRESENT_DELIVERED', () => {
        this.skierRig.triggerDeliveryCheer();
      }),
      eventBus.on('PLAYER_WIPEOUT', (ev) => {
        if (ev.effect === 'stumble') {
          this.stumbleBurstVfx.trigger();
          this.skierRig.triggerStumble();
        }
      }),
      eventBus.on('GOLDEN_GLOW_ACTIVATED', (ev) => {
        this.goldenGlowShockwaveVfx.trigger(ev.pointMultiplier);
      }),
      eventBus.on('SPEED_PATCH_ENTERED', (ev) => {
        this.carveSprayVfx.triggerTailwindBurst(
          ev.worldX,
          ev.worldY,
          ev.worldZ,
          this.skierRig.rootGroup.rotation.y,
          this.sharedMaterials.sharedUniforms.uBlizzardDim.value,
        );
      }),
    );
  }

  get isContextLost(): boolean {
    return this.contextLost;
  }

  getGraphicsTracker(): GraphicsTracker {
    return this.tracker;
  }

  getSharedLightingUniforms(): SharedLightingUniforms {
    return this.sharedMaterials.sharedUniforms;
  }

  /**
   * Overrides the active perspective camera pose (and optional vertical FOV in degrees)
   * for deterministic QA / visual capture framing without mutating simulation state.
   */
  setCameraOverride(
    posX: number,
    posY: number,
    posZ: number,
    lookAtX: number,
    lookAtY: number,
    lookAtZ: number,
    fovDeg?: number,
  ): void {
    if (this.disposed) return;
    if (!this.cameraOverrideActive) {
      this.savedCameraPos.copy(this.camera.position);
      this.savedCameraQuat.copy(this.camera.quaternion);
    }
    const fbPosX = this.cameraOverrideActive ? this.cameraOverride.posX : this.camera.position.x;
    const fbPosY = this.cameraOverrideActive ? this.cameraOverride.posY : this.camera.position.y;
    const fbPosZ = this.cameraOverrideActive ? this.cameraOverride.posZ : this.camera.position.z;
    this.cameraOverride.posX = finiteOr(posX, fbPosX);
    this.cameraOverride.posY = finiteOr(posY, fbPosY);
    this.cameraOverride.posZ = finiteOr(posZ, fbPosZ);
    this.cameraOverride.lookAtX = finiteOr(lookAtX, this.cameraOverride.lookAtX);
    this.cameraOverride.lookAtY = finiteOr(lookAtY, this.cameraOverride.lookAtY);
    this.cameraOverride.lookAtZ = finiteOr(lookAtZ, this.cameraOverride.lookAtZ);
    this.cameraOverride.fovDeg =
      fovDeg !== undefined && Number.isFinite(fovDeg) && fovDeg > 1 && fovDeg < 175
        ? fovDeg
        : null;
    this.cameraOverrideActive = true;
    this.applyCameraOverrideToPerspectiveCamera();
  }

  /**
   * Clears any active QA/capture camera override so `sync()` resumes tracking `simState` camera poses.
   */
  clearCameraOverride(): void {
    if (!this.cameraOverrideActive) return;
    this.cameraOverrideActive = false;
    this.cameraOverride.fovDeg = null;
    this.camera.position.copy(this.savedCameraPos);
    this.camera.quaternion.copy(this.savedCameraQuat);
    this.camera.fov = computeVerticalFovDeg(
      this.lastMinHFovDeg,
      this.lastSpeedFovBoostDeg,
      this.aspect,
      this.visibilityTuning.portraitFov,
    );
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  /**
   * Resets atmospheric smoothing inside `SnowVfx` so the next `sync()` snaps fog, sky, lighting,
   * and precipitation palette 1:1 without exponential transition lag.
   */
  snapAtmosphere(): void {
    if (this.disposed) return;
    this.snowVfx.reset();
  }

  /**
   * Returns true when WebGL context is healthy, landmark assets are ready, and all clipmap/scenery
   * streaming queues have drained.
   */
  isAssetReady(): boolean {
    if (this.disposed || this.contextLost) return false;
    return (
      this.landmarkStreamer.pendingCount === 0 &&
      this.clipmapStore.pendingWorkCount === 0 &&
      this.sceneryStreamer.queuedCellCount === 0
    );
  }

  /**
   * Synchronously drains clipmap terrain textures, off-piste scenery cells, and landmarks
   * until `queuedChunks === 0` or `maxSteps` iterations have run, then renders one clean frame.
   */
  flushStreaming(
    simState: ReadonlySimState,
    maxSteps = 120,
  ): { readonly steps: number; readonly queuedChunks: number } {
    if (this.disposed) {
      return { steps: 0, queuedChunks: 0 };
    }
    if (this.contextLost) {
      return { steps: 0, queuedChunks: this.getStats().queuedChunks };
    }
    const limit = Math.max(1, Math.floor(Number.isFinite(maxSteps) ? maxSteps : 120));
    let steps = 0;
    while (steps < limit) {
      if (this.contextLost) break;
      this.sync(simState, 1, 0, 50, false);
      steps++;
      if (this.getStats().queuedChunks === 0 && this.landmarkStreamer.pendingCount === 0) {
        break;
      }
    }
    if (this.renderer && !this.contextLost) {
      this.renderer.render(this.scene, this.camera);
      if (this.profiler) {
        this.profiler.setCounter('drawCalls', this.renderer.info.render.calls);
        this.profiler.setCounter('triangles', this.renderer.info.render.triangles);
      }
    }
    return { steps, queuedChunks: this.getStats().queuedChunks };
  }

  /**
   * Projects a current world-space coordinate into CSS viewport pixels without allocating.
   * Returns false when behind the camera near plane or outside finite clip range.
   */
  readonly projectWorldToScreen = (
    worldX: number,
    worldY: number,
    worldZ: number,
    out: { x: number; y: number; visible: boolean },
  ): boolean => {
    if (
      this.disposed ||
      !Number.isFinite(worldX) ||
      !Number.isFinite(worldY) ||
      !Number.isFinite(worldZ)
    ) {
      out.visible = false;
      return false;
    }

    this._projScratch.set(worldX, worldY, worldZ).applyMatrix4(this.camera.matrixWorldInverse);
    if (this._projScratch.z >= -this.camera.near) {
      out.visible = false;
      return false;
    }

    this._projScratch.applyMatrix4(this.camera.projectionMatrix);
    if (
      !Number.isFinite(this._projScratch.x) ||
      !Number.isFinite(this._projScratch.y) ||
      !Number.isFinite(this._projScratch.z) ||
      this._projScratch.z > 1.0
    ) {
      out.visible = false;
      return false;
    }

    out.x = (this._projScratch.x * 0.5 + 0.5) * this.viewportWidth;
    out.y = (-this._projScratch.y * 0.5 + 0.5) * this.viewportHeight;
    out.visible = true;
    return true;
  };

  resize(width: number, height: number): void {
    if (this.disposed) return;
    this.viewportWidth = sanitizeViewportDim(width, this.viewportWidth);
    this.viewportHeight = sanitizeViewportDim(height, this.viewportHeight);
    this.aspect = this.viewportWidth / this.viewportHeight;

    this.camera.aspect = this.aspect;
    this.camera.fov =
      this.cameraOverrideActive && this.cameraOverride.fovDeg !== null
        ? this.cameraOverride.fovDeg
        : computeVerticalFovDeg(
            this.lastMinHFovDeg,
            this.lastSpeedFovBoostDeg,
            this.aspect,
            this.visibilityTuning.portraitFov,
          );
    this.camera.updateProjectionMatrix();
    syncOutlineMaterialForAspect(
      this.outlineMaterial,
      this.aspect,
      this.visibilityTuning.outline,
    );
    this.instancePools.syncOutlineAspect(this.aspect, this.visibilityTuning.outline);

    if (this.renderer) {
      const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
      this.renderer.setPixelRatio(Math.min(dpr, this.maxPixelRatio));
      this.renderer.setSize(this.viewportWidth, this.viewportHeight, false);
    }
  }

  /**
   * Clears cached terrain clipmap textures, scenery cells, landmarks, and transient VFX
   * so stage switches or run resets (including tick-0 menu previews) rebuild cleanly.
   */
  resetForNewRun(simState?: ReadonlySimState): void {
    if (this.disposed) return;
    if (simState) {
      this.lastRebaseCount = simState.rebase.rebaseCount;
      this.lastOriginOffsetX = simState.rebase.offsetX;
      this.lastOriginOffsetY = simState.rebase.offsetY;
      this.lastOriginOffsetZ = simState.rebase.offsetZ;
      this.smokeClockSec = simState.elapsedSec;
      this.sceneryStreamer.attachStore(simState.scenery);
    } else {
      this.lastRebaseCount = 0;
      this.lastOriginOffsetX = 0;
      this.lastOriginOffsetY = 0;
      this.lastOriginOffsetZ = 0;
      this.smokeClockSec = 0;
    }
    this.syncNoiseOriginUniforms();
    this.clipmapStore.reset();
    this.sceneryStreamer.clearAll();
    this.landmarkStreamer.clearAll();
    this.goalVillageRailings.reset();
    this.goalSpectatorCache.reset();
    this.deliveryChildCache.reset();
    this.contactShadows.reset();
    this.instancePools.resetTransientRefs();
    this.carveSprayVfx.reset();
    this.stumbleBurstVfx.reset();
    this.goldenGlowShockwaveVfx.reset();
    this.skiTracks.reset();
    this.speedPatchRibbons.reset();
    this.deliveryZoneGlows.reset();
    this.snowVfx.reset();
    this.skierRig.reset();
    this.backpackStack.reset();
    this.bagFullBlend =
      simState &&
      simState.maxCarryCapacity > 0 &&
      simState.carriedCount >= simState.maxCarryCapacity
        ? 1
        : 0;
    this.rescueHelicopter.reset();
    this.transitionAngels.reset();
    this.whiteoutStormVfx.resetIfInactive(simState);
    this.lastTickCount = -1;
    this.lastWorldGeneration = simState ? simState.worldGeneration : -1;
    this.lastActiveStageId = '';
    this.lastRootSegmentSeed = -1;
  }

  /**
   * Synchronizes all Three.js scene objects, CDLOD clipmap textures & quadtree instances,
   * decoupled scenery cells, instanced pools, and VFX with `ReadonlySimState` (zero allocations).
   */
  sync(
    simState: ReadonlySimState,
    alpha: number,
    frameDtSec: number,
    budgetMs?: number,
    renderFrame = true,
  ): void {
    if (this.disposed) return;
    const syncStartMs = this.nowMs();

    const sameTickRunReset =
      this.lastTickCount >= 0 &&
      simState.tickCount === 0 &&
      (simState.activeStageId !== this.lastActiveStageId ||
        simState.trailWindow.curr.seed !== this.lastRootSegmentSeed);

    // Safeguard in case state reset or rebased before event listener attachment
    if (
      simState.worldGeneration !== this.lastWorldGeneration ||
      simState.tickCount < this.lastTickCount ||
      simState.rebase.rebaseCount < this.lastRebaseCount ||
      sameTickRunReset
    ) {
      this.resetForNewRun(simState);
    } else if (simState.rebase.rebaseCount > this.lastRebaseCount) {
      this.applyWorldRebase(
        simState.rebase.rebaseCount,
        simState.rebase.offsetX,
        simState.rebase.offsetY,
        simState.rebase.offsetZ,
      );
    } else if (
      simState.rebase.offsetX !== this.lastOriginOffsetX ||
      simState.rebase.offsetY !== this.lastOriginOffsetY ||
      simState.rebase.offsetZ !== this.lastOriginOffsetZ
    ) {
      this.lastOriginOffsetX = simState.rebase.offsetX;
      this.lastOriginOffsetY = simState.rebase.offsetY;
      this.lastOriginOffsetZ = simState.rebase.offsetZ;
      this.syncNoiseOriginUniforms();
    }
    this.lastTickCount = simState.tickCount;
    this.lastWorldGeneration = simState.worldGeneration;
    this.lastActiveStageId = simState.activeStageId;
    this.lastRootSegmentSeed = simState.trailWindow.curr.seed;

    this.lastMinHFovDeg = simState.currCamera.minHorizontalFovDeg;
    this.lastSpeedFovBoostDeg = simState.currCamera.speedFovBoostDeg;

    let camDx: number;
    let camDz: number;
    if (this.cameraOverrideActive) {
      this.applyCameraOverrideToPerspectiveCamera();
      camDx = this.cameraOverride.lookAtX - this.cameraOverride.posX;
      camDz = this.cameraOverride.lookAtZ - this.cameraOverride.posZ;
    } else {
      syncPerspectiveCamera(
        this.camera,
        simState.prevCamera,
        simState.currCamera,
        alpha,
        this.aspect,
        this.visibilityTuning.portraitFov,
      );
      this.camera.updateMatrixWorld();
      camDx = simState.currCamera.lookAtX - simState.currCamera.posX;
      camDz = simState.currCamera.lookAtZ - simState.currCamera.posZ;
    }
    const camLen = Math.hypot(camDx, camDz);
    const camFwdX = camLen > 1e-4 ? camDx / camLen : -Math.sin(simState.currSkier.headingRad);
    const camFwdZ = camLen > 1e-4 ? camDz / camLen : -Math.cos(simState.currSkier.headingRad);

    const t = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
    const interpSkierX =
      simState.prevSkier.posX + (simState.currSkier.posX - simState.prevSkier.posX) * t;
    const interpSkierY =
      simState.prevSkier.posY + (simState.currSkier.posY - simState.prevSkier.posY) * t;
    const interpSkierZ =
      simState.prevSkier.posZ + (simState.currSkier.posZ - simState.prevSkier.posZ) * t;
    if (this.cameraOverrideActive) {
      this.updateDirectionalShadowFrustum(
        this.cameraOverride.lookAtX,
        this.cameraOverride.lookAtY,
        this.cameraOverride.lookAtZ,
        0,
        0,
        0,
      );
    } else {
      this.updateDirectionalShadowFrustum(interpSkierX, interpSkierY, interpSkierZ, camFwdX, camFwdZ);
    }

    const bagFullTarget =
      simState.maxCarryCapacity > 0 && simState.carriedCount >= simState.maxCarryCapacity ? 1 : 0;
    if (frameDtSec <= 0 || simState.tickCount === 0) {
      this.bagFullBlend = bagFullTarget;
    } else if (!simState.paused) {
      const rate = bagFullTarget > this.bagFullBlend ? 11.0 : 18.0;
      this.bagFullBlend = damp(
        this.bagFullBlend,
        bagFullTarget,
        rate,
        clampFinite(frameDtSec, 0, 0.1, 0),
      );
      if (Math.abs(bagFullTarget - this.bagFullBlend) < 1e-3) {
        this.bagFullBlend = bagFullTarget;
      }
    }

    this.presentAssets.uPresentTime.value = simState.elapsedSec;
    this.skierRig.sync(simState, alpha, simState.paused ? 0 : frameDtSec);
    this.rescueHelicopter.sync(simState, alpha, simState.paused ? 0 : frameDtSec, this.camera);
    this.transitionAngels.sync(
      simState,
      alpha,
      simState.paused ? 0 : frameDtSec,
      this.camera,
      this.skierRig.visualScale,
    );
    this.backpackStack.sync(simState, frameDtSec);

    this.tossedPresents.sync(simState, alpha);
    this.contactShadows.sync(
      simState,
      alpha,
      this.deliveryChildCache,
      this.goalSpectatorCache,
      this.bagFullBlend,
    );
    this.skiTracks.sync(simState, simState.paused ? 0 : frameDtSec);
    this.speedPatchRibbons.sync(simState, simState.paused ? 0 : frameDtSec);
    this.deliveryZoneGlows.sync(simState, simState.paused ? 0 : frameDtSec);
    this.snowVfx.sync(
      simState,
      this.camera,
      simState.paused && simState.tickCount > 0 ? 0 : frameDtSec,
      true,
    );
    this.whiteoutStormVfx.sync(simState, simState.paused ? 0 : frameDtSec, this.aspect);
    if (!simState.paused || simState.tickCount === 0) {
      this.smokeClockSec += clampFinite(frameDtSec, 0, 0.1, 0);
    }
    const sunsetP = simState.sunsetProgress ?? 0;
    const skySunX = LIGHT_BACK_X * (1 - sunsetP) + 0.22 * sunsetP;
    const skySunY = LIGHT_BACK_Y * (1 - sunsetP) + 0.08 * sunsetP;
    const skySunZ = LIGHT_BACK_Z * (1 - sunsetP) + -0.97 * sunsetP;
    this.skyDome.sync(
      this.camera,
      this.snowVfx.fog.color,
      this.snowVfx.skyBottomColor,
      this.snowVfx.skyTopColor,
      this.dirLight.color,
      skySunX,
      skySunY,
      skySunZ,
      this.sharedMaterials.sharedUniforms.uBlizzardDim.value,
      sunsetP,
      this.smokeClockSec,
    );
    this.carveSprayVfx.update(
      simState.paused ? 0 : frameDtSec,
      simState.currSkier,
      simState.surfaceSample.surfaceType,
      this.sharedMaterials.sharedUniforms.uBlizzardDim.value,
      this.camera,
      this.skierRig.visualScale,
      simState.speedBoostIntensity,
    );
    this.stumbleBurstVfx.sync(
      interpSkierX,
      interpSkierY,
      interpSkierZ,
      this.skierRig.visualScale,
      this.camera,
      simState.paused ? 0 : frameDtSec,
    );
    this.goldenGlowShockwaveVfx.sync(
      interpSkierX,
      interpSkierY,
      interpSkierZ,
      this.skierRig.visualScale,
      this.camera,
      simState.paused ? 0 : frameDtSec,
    );
    this.debugOverlay.sync(simState);

    const totalBudgetMs =
      budgetMs !== undefined
        ? Math.max(1, budgetMs)
        : Math.max(DEFAULT_TERRAIN_STREAM_BUDGET_MS - Math.max(0, this.nowMs() - syncStartMs), 1);

    this.landmarkStreamer.sync(
      simState.trailWindow,
      this.smokeClockSec,
      this.camera,
      simState.activeWeather.windLateral,
    );
    this.goalVillageRailings.sync(simState);

    // 0. Attach shared sim SceneryCellStore and inspect fieldRevision/dirtyRects BEFORE clipmapStore acks!
    this.sceneryStreamer.attachStore(simState.scenery);
    this.sceneryStreamer.invalidateForFieldChange(simState.mountainField);

    // 1. Update toroidal CDLOD DataArrayTextures & CPU mirrors within budget
    const clipStartMs = this.nowMs();
    const clipShare = this.sceneryStreamer.queuedCellCount > 0 ? 0.72 : 0.85;
    const clipBudgetMs = Math.max(
      0.5,
      Math.min(totalBudgetMs * clipShare, DEFAULT_CLIPMAP_STREAM_BUDGET_MS + totalBudgetMs * 0.5),
    );
    this.clipmapStore.update(
      simState.mountainField,
      simState.currSkier.posX,
      simState.currSkier.posY,
      simState.currSkier.posZ,
      this.contextLost ? null : this.renderer,
      clipBudgetMs,
    );

    // 1b. Update ground-hugging spindrift after L0 clipmap mirror refresh (~0 evaluateHeight calls)
    this.snowVfx.flushDeferredSpindrift(simState);

    // 2. Rebuild 1-draw-call CDLOD quadtree patch list & clipmap uniforms
    const activeFogDensity = this.snowVfx.fog.density;
    const terrainMaxDrawDistM =
      activeFogDensity > 1e-4 ? (1.6 / activeFogDensity) * 2.4 : undefined;
    this.terrainClipmap.update(
      this.clipmapStore,
      interpSkierX,
      interpSkierZ,
      simState.mountainField.originOffsetX,
      simState.mountainField.originOffsetY,
      simState.mountainField.originOffsetZ,
      this.camera,
      terrainMaxDrawDistM,
    );

    // 3. Stream decoupled 32m deterministic off-piste scenery cells using remaining budget
    const clipElapsedMs = Math.max(0, this.nowMs() - clipStartMs);
    const sceneryBudgetMs = Math.max(0.5, totalBudgetMs - clipElapsedMs);
    this.sceneryStreamer.step(
      simState.trailWindow,
      simState.mountainField,
      simState.currSkier.posX,
      simState.currSkier.posZ,
      camFwdX,
      camFwdZ,
      sceneryBudgetMs,
    );
    this.profiler?.recordStreamMs(Math.max(0, this.nowMs() - clipStartMs));

    this.instancePools.sync(
      simState,
      alpha,
      this.sceneryStreamer,
      this.camera,
      frameDtSec,
      this.deliveryChildCache,
      this.goalSpectatorCache,
      this.bagFullBlend,
    );

    if (renderFrame && this.renderer && !this.contextLost) {
      this.renderer.render(this.scene, this.camera);
    }

    if (this.profiler) {
      this.profiler.setCounter('drawCalls', this.renderer?.info.render.calls ?? 0);
      this.profiler.setCounter('triangles', this.renderer?.info.render.triangles ?? 0);
      this.profiler.setCounter('activeChunks', this.terrainClipmap.patchCount);
      this.profiler.setCounter('trackedObjects', this.tracker.getStats().activeObjects);
    }
  }

  runLeakCheck(minAgeSec = 20, updateSnapshot = true): LeakReport {
    return this.tracker.checkLeaks(minAgeSec, updateSnapshot, this.scene);
  }

  getStats(): ThreeRendererStats {
    return {
      graphics: this.tracker.getStats(),
      drawCalls: this.renderer?.info.render.calls ?? 0,
      triangles: this.renderer?.info.render.triangles ?? 0,
      geometries: this.renderer?.info.memory.geometries ?? 0,
      textures: this.renderer?.info.memory.textures ?? 0,
      canvasWidth: this.renderer?.domElement.width ?? 0,
      canvasHeight: this.renderer?.domElement.height ?? 0,
      pixelRatio: this.renderer ? this.renderer.getPixelRatio() : 1,
      antialias: this.antialiasEnabled,
      activeChunks: this.terrainClipmap.patchCount,
      queuedChunks: this.clipmapStore.pendingWorkCount + this.sceneryStreamer.queuedCellCount,
      contextLost: this.contextLost,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (let i = 0; i < this.unsubscribers.length; i++) {
      this.unsubscribers[i]!();
    }
    this.unsubscribers.length = 0;

    this.dirLight.shadow.dispose();
    this.terrainClipmap.dispose();
    this.clipmapStore.reset();
    this.sceneryStreamer.detachAndClearOwned();
    this.landmarkStreamer.clearAll();
    this.goalVillageRailings.reset();
    this.goalSpectatorCache.reset();
    this.deliveryChildCache.reset();
    this.contactShadows.reset();
    this.instancePools.resetTransientRefs();
    this.skierRig.dispose();
    this.rescueHelicopter.dispose();
    this.transitionAngels.dispose();
    this.whiteoutStormVfx.dispose();
    this.skyDome.dispose();
    this.snowVfx.dispose();
    this.carveSprayVfx.dispose();
    this.stumbleBurstVfx.dispose();
    this.goldenGlowShockwaveVfx.dispose();
    this.tracker.disposeAll();

    if (this.renderer) {
      const canvas = this.renderer.domElement;
      canvas.removeEventListener('webglcontextlost', this.onContextLost, false);
      canvas.removeEventListener('webglcontextrestored', this.onContextRestored, false);
      if (canvas.parentElement === this.container) {
        this.container?.removeChild(canvas);
      }
      this.renderer.dispose();
    }
  }

  private applyWorldRebase(
    rebaseCount: number,
    totalOffsetX: number,
    totalOffsetY: number,
    totalOffsetZ: number,
  ): void {
    const dx = totalOffsetX - this.lastOriginOffsetX;
    const dy = totalOffsetY - this.lastOriginOffsetY;
    const dz = totalOffsetZ - this.lastOriginOffsetZ;
    this.lastRebaseCount = rebaseCount;
    this.lastOriginOffsetX = totalOffsetX;
    this.lastOriginOffsetY = totalOffsetY;
    this.lastOriginOffsetZ = totalOffsetZ;
    this.syncNoiseOriginUniforms();
    // ClipmapDataStore needs ZERO work/uploads on WORLD_REBASED; only scenery cell origins shift
    this.sceneryStreamer.handleWorldRebased(dx, dy, dz);
    this.landmarkStreamer.handleWorldRebased(dx, dy, dz);
    this.snowVfx.handleWorldRebased(dx, dy, dz);
    this.carveSprayVfx.shiftOrigin(dx, dy, dz);
    this.skierRig.handleWorldRebased(dx, dy, dz);
    this.rescueHelicopter.handleWorldRebased(dx, dy, dz);
    this.transitionAngels.handleWorldRebased(dx, dy, dz);
    this.dirLight.target.position.x -= dx;
    this.dirLight.target.position.y -= dy;
    this.dirLight.target.position.z -= dz;
    this.dirLight.position.x -= dx;
    this.dirLight.position.y -= dy;
    this.dirLight.position.z -= dz;
    this.dirLight.target.updateMatrixWorld();

    this.savedCameraPos.x -= dx;
    this.savedCameraPos.y -= dy;
    this.savedCameraPos.z -= dz;
    if (this.cameraOverrideActive) {
      this.cameraOverride.posX -= dx;
      this.cameraOverride.posY -= dy;
      this.cameraOverride.posZ -= dz;
      this.cameraOverride.lookAtX -= dx;
      this.cameraOverride.lookAtY -= dy;
      this.cameraOverride.lookAtZ -= dz;
      this.applyCameraOverrideToPerspectiveCamera();
    }
  }

  private syncNoiseOriginUniforms(): void {
    this.sharedMaterials.sharedUniforms.uNoiseOriginModXZ.value.set(
      positiveMod(this.lastOriginOffsetX, NOISE_ORIGIN_MOD_PERIOD),
      positiveMod(this.lastOriginOffsetZ, NOISE_ORIGIN_MOD_PERIOD),
    );
    this.sharedMaterials.sharedUniforms.uNoiseOriginModY.value = positiveMod(
      this.lastOriginOffsetY,
      NOISE_ORIGIN_MOD_PERIOD,
    );
  }

  /**
   * Centers the directional ortho shadow frustum +28 m ahead of the skier and snaps
   * its light-space axes in absolute (rebase-invariant) coordinates to exact shadow
   * map texel increments to prevent shadow edge shimmer/crawl across motion and rebases.
   */
  private updateDirectionalShadowFrustum(
    skierX: number,
    skierY: number,
    skierZ: number,
    camFwdX: number,
    camFwdZ: number,
    forwardBiasM = SHADOW_FORWARD_BIAS_M,
  ): void {
    const absFocusX = skierX + camFwdX * forwardBiasM + this.lastOriginOffsetX;
    const absFocusY = skierY + SHADOW_VERTICAL_BIAS_M + this.lastOriginOffsetY;
    const absFocusZ = skierZ + camFwdZ * forwardBiasM + this.lastOriginOffsetZ;

    const projRight =
      absFocusX * LIGHT_RIGHT_X + absFocusY * LIGHT_RIGHT_Y + absFocusZ * LIGHT_RIGHT_Z;
    const projUp = absFocusX * LIGHT_UP_X + absFocusY * LIGHT_UP_Y + absFocusZ * LIGHT_UP_Z;
    const projBack =
      absFocusX * LIGHT_BACK_X + absFocusY * LIGHT_BACK_Y + absFocusZ * LIGHT_BACK_Z;

    const snappedRight = Math.round(projRight / SHADOW_TEXEL_WORLD_X) * SHADOW_TEXEL_WORLD_X;
    const snappedUp = Math.round(projUp / SHADOW_TEXEL_WORLD_Y) * SHADOW_TEXEL_WORLD_Y;
    const snappedBack = Math.round(projBack / 0.25) * 0.25;

    const targetX =
      snappedRight * LIGHT_RIGHT_X +
      snappedUp * LIGHT_UP_X +
      snappedBack * LIGHT_BACK_X -
      this.lastOriginOffsetX;
    const targetY =
      snappedRight * LIGHT_RIGHT_Y +
      snappedUp * LIGHT_UP_Y +
      snappedBack * LIGHT_BACK_Y -
      this.lastOriginOffsetY;
    const targetZ =
      snappedRight * LIGHT_RIGHT_Z +
      snappedUp * LIGHT_UP_Z +
      snappedBack * LIGHT_BACK_Z -
      this.lastOriginOffsetZ;

    this.dirLight.target.position.set(targetX, targetY, targetZ);
    this.dirLight.position.set(
      targetX + LIGHT_BACK_X * SHADOW_LIGHT_DISTANCE_M,
      targetY + LIGHT_BACK_Y * SHADOW_LIGHT_DISTANCE_M,
      targetZ + LIGHT_BACK_Z * SHADOW_LIGHT_DISTANCE_M,
    );
    this.dirLight.target.updateMatrixWorld();
  }

  private applyCameraOverrideToPerspectiveCamera(): void {
    const ov = this.cameraOverride;
    this.camera.position.set(ov.posX, ov.posY, ov.posZ);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(ov.lookAtX, ov.lookAtY, ov.lookAtZ);
    const nextVfov =
      ov.fovDeg !== null
        ? ov.fovDeg
        : computeVerticalFovDeg(
            this.lastMinHFovDeg,
            this.lastSpeedFovBoostDeg,
            this.aspect,
            this.visibilityTuning.portraitFov,
          );
    let projDirty = false;
    if (Math.abs(this.camera.aspect - this.aspect) > 1e-5) {
      this.camera.aspect = this.aspect;
      projDirty = true;
    }
    if (Math.abs(this.camera.fov - nextVfov) > 1e-3) {
      this.camera.fov = nextVfov;
      projDirty = true;
    }
    if (projDirty) {
      this.camera.updateProjectionMatrix();
    }
    this.camera.updateMatrixWorld();
  }

  private handleContextRestored(): void {
    if (!this.renderer) return;
    const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
    this.renderer.setPixelRatio(Math.min(dpr, this.maxPixelRatio));
    this.renderer.setSize(this.viewportWidth, this.viewportHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.needsUpdate = true;

    this.tracker.markAllForContextRestore();
    // Re-upload all 4 CDLOD DataArrayTextures instantaneously from CPU mirrors
    this.clipmapStore.handleContextRestored(this.renderer);
  }
}
