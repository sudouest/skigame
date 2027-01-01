import * as THREE from 'three';
import { getSkierDef } from '../../content/characters';
import { getCreatureDef } from '../../content/creatures';
import { getDeliveryZoneDef } from '../../content/deliveryZones';
import { getHazardDef, resolveHazardShadowRadiusMult } from '../../content/hazards';
import {
  getPresentDef,
  PRESENT_COMMON,
} from '../../content/presents';
import {
  CHARACTER_SCALE_TUNING,
  extractVisualScale,
  resolveChildScaleMultiplier,
  resolveChildSlotSpreadMultiplier,
  resolveCreatureScaleMultiplier,
  resolveSkierVisualScale,
  type CharacterScaleTuning,
} from '../../content/visibilityTuning';
import { clamp, finiteOr, lerp } from '../../core/math';
import {
  createDeckSurfaceOut,
  createMountainSampleOut,
  evaluateDeckSurfaceAt,
  type ReadonlySimState,
  type TerrainFieldView,
} from '../../sim/contracts';
import { CHILD_SHADOW_RADIUS_M } from './characterSpriteAtlas';
import { hashStringU32, markAttributeUploadRange, type GraphicsUtils } from './graphicsUtils';
import type { GoalSpectatorPlacementCache } from './goalSpectatorsCache';
import {
  computeGoldenGlowStrength,
  evaluatePresentHoverClearance,
  PRESENT_VISUAL_METRICS,
} from './models/presentModels';
import {
  CHILD_SLOT_SPREAD_M,
  computeChildBeckonWeight,
  computeDeliveryZoneHash,
  createBillboardAnimPose,
  evaluateChildAnimPose,
  resolveChildVariant,
  resolveChildVisualScale,
} from './spriteAnimation';

const MAX_SHADOWS = 1024;
const SHADOW_TEX_SIZE = 64;
const MAX_CACHED_DELIVERY_CHILDREN = 192;
const MAX_CACHED_PRESENTS = 1024;

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _normal = new THREE.Vector3();
const _mountainScratch = createMountainSampleOut();
const _deckScratch = createDeckSurfaceOut();
const _childPoseScratch = createBillboardAnimPose('child_idle_0');

/**
 * Zero-alloc shared cache of DeliveryZone child world placements `(x, y, z)` and terrain normals
 * `(nx, ny, nz)`, shared between `ContactShadows` and `InstancePools` so steady-state frames
 * perform **0** per-child terrain evaluations (down from `5 * N`).
 */
export class DeliveryChildPlacementCache {
  readonly posX = new Float32Array(MAX_CACHED_DELIVERY_CHILDREN);
  readonly posY = new Float32Array(MAX_CACHED_DELIVERY_CHILDREN);
  readonly posZ = new Float32Array(MAX_CACHED_DELIVERY_CHILDREN);
  readonly normX = new Float32Array(MAX_CACHED_DELIVERY_CHILDREN);
  readonly normY = new Float32Array(MAX_CACHED_DELIVERY_CHILDREN);
  readonly normZ = new Float32Array(MAX_CACHED_DELIVERY_CHILDREN);
  readonly zoneIndex = new Int16Array(MAX_CACHED_DELIVERY_CHILDREN);
  readonly childIndex = new Uint8Array(MAX_CACHED_DELIVERY_CHILDREN);
  readonly zoneHash = new Uint32Array(MAX_CACHED_DELIVERY_CHILDREN);
  count = 0;

  private lastWorldGen = -1;
  private lastRebaseCount = -1;
  private lastFieldRev = -1;
  private lastFieldRef: TerrainFieldView | undefined = undefined;
  private lastZoneCount = -1;
  private lastSpreadM = NaN;
  private lastDefHash = 0;
  private lastChecksum = NaN;

  reset(): void {
    this.count = 0;
    this.lastWorldGen = -1;
    this.lastRebaseCount = -1;
    this.lastFieldRev = -1;
    this.lastFieldRef = undefined;
    this.lastZoneCount = -1;
    this.lastSpreadM = NaN;
    this.lastDefHash = 0;
    this.lastChecksum = NaN;
  }

  sync(simState: ReadonlySimState, childSpreadM: number): void {
    const zones = simState.entities.deliveryZones;
    const field = simState.mountainField;
    const fieldRev = field ? field.fieldRevision : -1;
    let checksum = simState.rebase.offsetX * 1.13 + simState.rebase.offsetZ * 2.17;
    let defHash = 0;
    for (let i = 0; i < zones.count; i++) {
      const k = i + 1;
      defHash = (Math.imul(defHash, 31) ^ hashStringU32(zones.defIds[i]!)) >>> 0;
      checksum +=
        zones.posX[i]! * (0.71 * k) + zones.posY[i]! * (1.37 * k) + zones.posZ[i]! * (0.53 * k) +
        zones.yawRad[i]! * (2.11 * k) + (zones.segmentIds[i] ?? 0) * (3.13 * k);
    }
    if (
      simState.worldGeneration === this.lastWorldGen && simState.rebase.rebaseCount === this.lastRebaseCount &&
      fieldRev === this.lastFieldRev && field === this.lastFieldRef &&
      zones.count === this.lastZoneCount && childSpreadM === this.lastSpreadM &&
      defHash === this.lastDefHash && checksum === this.lastChecksum
    ) {
      return;
    }
    this.lastWorldGen = simState.worldGeneration; this.lastRebaseCount = simState.rebase.rebaseCount;
    this.lastFieldRev = fieldRev; this.lastFieldRef = field;
    this.lastZoneCount = zones.count; this.lastSpreadM = childSpreadM;
    this.lastDefHash = defHash; this.lastChecksum = checksum;

    const effectiveSpread = finiteOr(childSpreadM, CHILD_SLOT_SPREAD_M);
    let out = 0;
    for (let i = 0; i < zones.count && out < MAX_CACHED_DELIVERY_CHILDREN; i++) {
      const zoneDef = getDeliveryZoneDef(zones.defIds[i]!);
      const childCount = zoneDef ? zoneDef.childVisuals.length : 1;
      const safeZx = finiteOr(zones.posX[i]!, 0);
      const safeZy = finiteOr(zones.posY[i]!, 0);
      const safeZz = finiteOr(zones.posZ[i]!, 0);
      const safeYaw = finiteOr(zones.yawRad[i]!, 0);
      const cosY = Math.cos(safeYaw), sinY = Math.sin(safeYaw);
      const zHash = computeDeliveryZoneHash(safeZx, safeZz, simState.rebase.offsetX, simState.rebase.offsetZ, zones.segmentIds[i] ?? 0);
      const zoneGroundY = field && childCount > 1 ? field.evaluateHeight(safeZx, safeZz) : 0;

      for (let c = 0; c < childCount && out < MAX_CACHED_DELIVERY_CHILDREN; c++) {
        const spread = (c - (childCount - 1) * 0.5) * effectiveSpread;
        const cx = safeZx + cosY * spread, cz = safeZz - sinY * spread;
        let cy = safeZy, nx = 0, ny = 1, nz = 0;
        if (field) {
          field.evaluate(cx, cz, _mountainScratch);
          if (spread !== 0) cy += _mountainScratch.heightY - zoneGroundY;
          nx = _mountainScratch.normalX; ny = _mountainScratch.normalY; nz = _mountainScratch.normalZ;
        }
        this.posX[out] = cx; this.posY[out] = cy; this.posZ[out] = cz;
        this.normX[out] = nx; this.normY[out] = ny; this.normZ[out] = nz;
        this.zoneIndex[out] = i; this.childIndex[out] = c; this.zoneHash[out] = zHash;
        out++;
      }
    }
    this.count = out;
  }
}

function createShadowBlobTexture(gfx: GraphicsUtils): THREE.DataTexture {
  const size = SHADOW_TEX_SIZE;
  const data = new Uint8Array(size * size * 4);
  const half = (size - 1) * 0.5;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const r = Math.hypot(dx, dy);
      // Soft-edged cartoon dark-blue shadow blob
      const falloff = clamp(1 - r, 0, 1);
      const alpha = Math.round(falloff * falloff * (3 - 2 * falloff) * 235);
      const idx = (y * size + x) * 4;
      data[idx] = 24;
      data[idx + 1] = 48;
      data[idx + 2] = 96;
      data[idx + 3] = alpha;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.name = 'ContactShadowBlobTex';
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  gfx.markAsCache(tex, 'ContactShadowBlobTex');
  return tex;
}

/**
 * Renders terrain-normal-aligned dark-blue cartoon contact shadows via a single `InstancedMesh`
 * (`polygonOffset`, `depthWrite: false`, `frustumCulled = false`).
 * Radius shrinks and alpha fades proportionally to airborne clearance `posY - groundY`.
 */
export class ContactShadows {
  readonly instancedMesh: THREE.InstancedMesh;
  readonly shadowTexture: THREE.DataTexture;
  private readonly shadowAlphas: Float32Array;
  private readonly shadowAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly scaleTuning: CharacterScaleTuning;
  private readonly fallbackChildCache = new DeliveryChildPlacementCache();
  private readonly presentShadowY = new Float32Array(MAX_CACHED_PRESENTS);
  private readonly presentAirClearance = new Float32Array(MAX_CACHED_PRESENTS);
  private readonly presentNormX = new Float32Array(MAX_CACHED_PRESENTS);
  private readonly presentNormY = new Float32Array(MAX_CACHED_PRESENTS);
  private readonly presentNormZ = new Float32Array(MAX_CACHED_PRESENTS);
  private lastPresentWorldGen = -1;
  private lastPresentRebase = -1;
  private lastPresentFieldRev = -1;
  private lastPresentFieldRef: TerrainFieldView | undefined = undefined;
  private lastPresentCount = -1;
  private lastPresentChecksum = NaN;
  private lastPresentDeckCount = -1;
  private lastPresentDeckChecksum = NaN;
  private activeCount = 0;

  constructor(
    gfx: GraphicsUtils,
    scaleTuning: CharacterScaleTuning = CHARACTER_SCALE_TUNING,
  ) {
    this.scaleTuning = scaleTuning;
    this.shadowTexture = createShadowBlobTexture(gfx);

    const planeGeo = new THREE.PlaneGeometry(2, 2);
    planeGeo.rotateX(-Math.PI * 0.5);
    planeGeo.name = 'ContactShadowPlaneGeo';

    this.shadowAlphas = new Float32Array(MAX_SHADOWS);
    this.shadowAlphaAttr = new THREE.InstancedBufferAttribute(this.shadowAlphas, 1);
    this.shadowAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    planeGeo.setAttribute('aShadowAlpha', this.shadowAlphaAttr);
    gfx.markAsCache(planeGeo, 'ContactShadowPlaneGeo');

    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: this.shadowTexture,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      fog: true,
    });
    mat.name = 'ContactShadowMaterial';
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
attribute float aShadowAlpha;
varying float vShadowAlpha;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
vShadowAlpha = aShadowAlpha;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying float vShadowAlpha;`,
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
diffuseColor.a *= vShadowAlpha;`,
        );
    };
    mat.customProgramCacheKey = () => 'contact-shadow-alpha-v1';
    gfx.markAsCache(mat, 'ContactShadowMaterial');

    this.instancedMesh = gfx.createInstancedMesh(
      planeGeo,
      mat,
      MAX_SHADOWS,
      'ContactShadowsPool',
    );
    this.instancedMesh.frustumCulled = false;
    this.instancedMesh.count = 0;
  }

  private pushShadow(
    x: number,
    groundY: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    baseRadius: number,
    clearance: number,
    baseAlpha: number,
  ): void {
    if (this.activeCount >= MAX_SHADOWS) return;
    const safeClearance = Math.max(0, clearance);
    const scaleFactor = clamp(1 - safeClearance * 0.12, 0.28, 1.0);
    const fadeAlpha = clamp(baseAlpha * (1 - safeClearance * 0.14), 0.08, baseAlpha);

    _normal.set(nx, ny, nz);
    const lenSq = _normal.lengthSq();
    if (lenSq > 1e-6) {
      _normal.multiplyScalar(1 / Math.sqrt(lenSq));
    } else {
      _normal.set(0, 1, 0);
    }
    if (_normal.y < -0.999) {
      _quat.set(1, 0, 0, 0);
    } else {
      _quat.setFromUnitVectors(_up, _normal);
    }

    _pos.set(
      x + _normal.x * 0.035,
      groundY + _normal.y * 0.035,
      z + _normal.z * 0.035,
    );
    const r = baseRadius * scaleFactor;
    _scale.set(r, 1, r);
    _mat4.compose(_pos, _quat, _scale);

    this.instancedMesh.setMatrixAt(this.activeCount, _mat4);
    this.shadowAlphas[this.activeCount] = fadeAlpha;
    this.activeCount++;
  }

  sync(
    simState: ReadonlySimState,
    alpha: number,
    deliveryChildCache?: DeliveryChildPlacementCache,
    goalSpectatorCache?: GoalSpectatorPlacementCache,
    bagFullBlend?: number,
  ): void {
    const t = clamp(alpha, 0, 1);
    this.activeCount = 0;

    // 1. Skier shadow (toned down to complement directional shadow as airborne height cue)
    const prevS = simState.prevSkier;
    const currS = simState.currSkier;
    const skX = lerp(prevS.posX, currS.posX, t);
    const skY = lerp(prevS.posY, currS.posY, t);
    const skZ = lerp(prevS.posZ, currS.posZ, t);
    const skGroundY = lerp(prevS.groundY, currS.groundY, t);
    const skierVisualScale = resolveSkierVisualScale(
      extractVisualScale(getSkierDef(simState.skierId)?.visual),
      this.scaleTuning,
    );
    this.pushShadow(
      skX,
      skGroundY,
      skZ,
      currS.normalX,
      currS.normalY,
      currS.normalZ,
      0.95 * skierVisualScale,
      skY - skGroundY,
      0.32,
    );

    // 2. Hazards (normal-aligned from HazardPoolView)
    const hazards = simState.entities.hazards;
    for (let i = 0; i < hazards.count; i++) {
      if (this.activeCount >= MAX_SHADOWS) break;
      const def = getHazardDef(hazards.defIds[i]!);
      const r = hazards.radius[i]! > 0 ? hazards.radius[i]! : (def?.collider.radius ?? 1);
      const mult = resolveHazardShadowRadiusMult(def);
      this.pushShadow(
        hazards.posX[i]!,
        hazards.posY[i]!,
        hazards.posZ[i]!,
        hazards.normalX[i]!,
        hazards.normalY[i]!,
        hazards.normalZ[i]!,
        r * mult,
        0,
        0.52,
      );
    }

    // 3. Creatures (interpolated pos + terrain normal + airborne clearance)
    const creatureScaleMult = resolveCreatureScaleMultiplier(this.scaleTuning);
    const creatures = simState.entities.creatures;
    for (let i = 0; i < creatures.count; i++) {
      if (this.activeCount >= MAX_SHADOWS) break;
      const def = getCreatureDef(creatures.defIds[i]!);
      const cx = lerp(creatures.prevPosX[i]!, creatures.posX[i]!, t);
      const cy = lerp(creatures.prevPosY[i]!, creatures.posY[i]!, t);
      const cz = lerp(creatures.prevPosZ[i]!, creatures.posZ[i]!, t);
      const r = creatures.radius[i]! > 0 ? creatures.radius[i]! : (def?.collider.radius ?? 1.2);
      this.pushShadow(
        cx,
        creatures.groundY[i]!,
        cz,
        creatures.normalX[i]!,
        creatures.normalY[i]!,
        creatures.normalZ[i]!,
        r * 1.15 * creatureScaleMult,
        cy - creatures.groundY[i]!,
        0.58,
      );
    }

    const mountainField = simState.mountainField;

    // 4. DeliveryZone Children (from shared DeliveryChildPlacementCache — 0 steady-state terrain evals!)
    const childScaleMult = resolveChildScaleMultiplier(this.scaleTuning);
    const childSpreadM = CHILD_SLOT_SPREAD_M * resolveChildSlotSpreadMultiplier(this.scaleTuning);
    const childCache = deliveryChildCache ?? this.fallbackChildCache;
    childCache.sync(simState, childSpreadM);
    const zones = simState.entities.deliveryZones;
    for (let k = 0; k < childCache.count; k++) {
      if (this.activeCount >= MAX_SHADOWS) break;
      const zIdx = childCache.zoneIndex[k]!;
      const c = childCache.childIndex[k]!;
      const zoneDef = getDeliveryZoneDef(zones.defIds[zIdx]!);
      const celebTimer = zones.celebratingTimer[zIdx]!;
      const beckonWeight = computeChildBeckonWeight(
        simState.carriedCount,
        zones.active[zIdx]! !== 0,
        simState.currSkier.posX,
        simState.currSkier.posZ,
        zones.posX[zIdx]!,
        zones.posZ[zIdx]!,
      );
      const variant = resolveChildVariant(zoneDef, c, childCache.zoneHash[k]!);
      evaluateChildAnimPose(
        simState.elapsedSec,
        celebTimer,
        c,
        _childPoseScratch,
        false,
        variant,
        beckonWeight,
      );
      const childScale = resolveChildVisualScale(zoneDef, c);

      this.pushShadow(
        childCache.posX[k]!,
        childCache.posY[k]!,
        childCache.posZ[k]!,
        childCache.normX[k]!,
        childCache.normY[k]!,
        childCache.normZ[k]!,
        CHILD_SHADOW_RADIUS_M * childScale * childScaleMult,
        _childPoseScratch.offsetY * childScaleMult * 2.2,
        0.52,
      );
    }

    // 4b. Goal Stage Village cheering & idling spectator children (0 steady-state terrain evals)
    if (goalSpectatorCache) {
      goalSpectatorCache.sync(simState);
      for (let k = 0; k < goalSpectatorCache.count; k++) {
        if (this.activeCount >= MAX_SHADOWS) break;
        const spec = goalSpectatorCache.specs[k]!;
        const celebTimer = goalSpectatorCache.cheerTimer[k]!;
        const flipX = goalSpectatorCache.facingFlipX[k]! !== 0;
        let offsetY = goalSpectatorCache.idleBobY[k]!;
        if (celebTimer > 0) {
          evaluateChildAnimPose(
            simState.elapsedSec + spec.phaseOffset,
            celebTimer,
            0,
            _childPoseScratch,
            flipX,
            spec.variant,
          );
          offsetY = _childPoseScratch.offsetY;
        }
        this.pushShadow(
          goalSpectatorCache.posX[k]!,
          goalSpectatorCache.posY[k]!,
          goalSpectatorCache.posZ[k]!,
          goalSpectatorCache.normX[k]!,
          goalSpectatorCache.normY[k]!,
          goalSpectatorCache.normZ[k]!,
          CHILD_SHADOW_RADIUS_M * spec.scale * childScaleMult,
          offsetY * childScaleMult * 2.2,
          0.52,
        );
      }
    }

    // 5. Uncollected presents (cached ground projection + live per-tier & Golden Glow hover clearance)
    const glowStrength = computeGoldenGlowStrength(simState.goldenGlowRemainingSec);
    let trailFwdX = 0;
    let trailFwdZ = -1;
    if (glowStrength > 0) {
      const camPosX = lerp(simState.prevCamera.posX, simState.currCamera.posX, t);
      const camPosZ = lerp(simState.prevCamera.posZ, simState.currCamera.posZ, t);
      const camLookX = lerp(simState.prevCamera.lookAtX, simState.currCamera.lookAtX, t);
      const camLookZ = lerp(simState.prevCamera.lookAtZ, simState.currCamera.lookAtZ, t);
      const refFwdX = camLookX - camPosX;
      const refFwdZ = camLookZ - camPosZ;
      const refFwdLen = Math.hypot(refFwdX, refFwdZ);
      if (refFwdLen > 1e-4) {
        trailFwdX = refFwdX / refFwdLen;
        trailFwdZ = refFwdZ / refFwdLen;
      }
    }
    const presents = simState.entities.presents;
    const decks = simState.entities.decks;
    const presentLimit = Math.min(presents.count, MAX_CACHED_PRESENTS);
    const pFieldRev = mountainField ? mountainField.fieldRevision : -1;
    let presentChecksum = 0;
    for (let i = 0; i < presentLimit; i++) {
      const k = i + 1;
      presentChecksum +=
        presents.posX[i]! * (0.37 * k) + presents.posY[i]! * (0.91 * k) + presents.posZ[i]! * (0.61 * k) +
        (presents.normalX[i] ?? 0) * (1.23 * k) + (presents.normalY[i] ?? 0) * (1.67 * k) + (presents.normalZ[i] ?? 0) * (2.09 * k);
    }
    let deckChecksum = 0;
    for (let i = 0; i < decks.count; i++) {
      const k = i + 1;
      deckChecksum +=
        decks.posX[i]! * (0.43 * k) +
        decks.posY[i]! * (0.83 * k) +
        decks.posZ[i]! * (0.59 * k) +
        decks.yawRad[i]! * (1.31 * k) +
        decks.pitchRad[i]! * (1.73 * k) +
        decks.width[i]! * (2.11 * k) +
        decks.length[i]! * (2.57 * k);
    }
    if (
      simState.worldGeneration !== this.lastPresentWorldGen || simState.rebase.rebaseCount !== this.lastPresentRebase ||
      pFieldRev !== this.lastPresentFieldRev || mountainField !== this.lastPresentFieldRef ||
      presentLimit !== this.lastPresentCount || presentChecksum !== this.lastPresentChecksum ||
      decks.count !== this.lastPresentDeckCount || deckChecksum !== this.lastPresentDeckChecksum
    ) {
      this.lastPresentWorldGen = simState.worldGeneration; this.lastPresentRebase = simState.rebase.rebaseCount;
      this.lastPresentFieldRev = pFieldRev; this.lastPresentFieldRef = mountainField;
      this.lastPresentCount = presentLimit; this.lastPresentChecksum = presentChecksum;
      this.lastPresentDeckCount = decks.count; this.lastPresentDeckChecksum = deckChecksum;
      for (let i = 0; i < presentLimit; i++) {
        const px = presents.posX[i]!, py = presents.posY[i]!, pz = presents.posZ[i]!;
        let nx = presents.normalX[i] ?? 0, ny = presents.normalY[i] ?? 0, nz = presents.normalZ[i] ?? 0;
        let shadowY = py, airClearance = 0;
        let surfY = Number.NaN;
        let surfNx = 0, surfNy = 1, surfNz = 0;
        if (mountainField) {
          mountainField.evaluate(px, pz, _mountainScratch);
          if (Number.isFinite(_mountainScratch.heightY)) {
            surfY = _mountainScratch.heightY;
            surfNx = _mountainScratch.normalX;
            surfNy = _mountainScratch.normalY;
            surfNz = _mountainScratch.normalZ;
          }
        }
        if (
          decks.count > 0 &&
          evaluateDeckSurfaceAt(px, pz, py, decks, _deckScratch, 0.35, 25.0) &&
          (!Number.isFinite(surfY) || _deckScratch.heightY >= surfY)
        ) {
          surfY = _deckScratch.heightY;
          surfNx = _deckScratch.normalX;
          surfNy = _deckScratch.normalY;
          surfNz = _deckScratch.normalZ;
        }
        if (Number.isFinite(surfY)) {
          const drop = py - surfY;
          if (drop > 0.2 && drop < 25) {
            shadowY = surfY;
            airClearance = drop;
            nx = surfNx;
            ny = surfNy;
            nz = surfNz;
          } else if (Math.abs(drop) <= 0.2) {
            shadowY = surfY;
          }
        }
        if (!(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz) && nx * nx + ny * ny + nz * nz > 1e-6)) {
          nx = Number.isFinite(surfY) ? surfNx : 0;
          ny = Number.isFinite(surfY) ? surfNy : 1;
          nz = Number.isFinite(surfY) ? surfNz : 0;
        }
        this.presentShadowY[i] = shadowY; this.presentAirClearance[i] = airClearance;
        this.presentNormX[i] = nx; this.presentNormY[i] = ny; this.presentNormZ[i] = nz;
      }
    }

    const resolvedBagFull =
      bagFullBlend !== undefined && Number.isFinite(bagFullBlend)
        ? clamp(bagFullBlend, 0, 1)
        : simState.maxCarryCapacity > 0 && simState.carriedCount >= simState.maxCarryCapacity
          ? 1
          : 0;
    const activeLoot = 1 - resolvedBagFull;
    const pDeflected = presents.deflected;
    const pPrevX = presents.prevPosX;
    const pPrevY = presents.prevPosY;
    const pPrevZ = presents.prevPosZ;
    const pDeflectP = presents.deflectProgress;
    for (let i = 0; i < presentLimit; i++) {
      if (this.activeCount >= MAX_SHADOWS) break;
      if (presents.collected[i]! !== 0) continue;
      const isDeflected = pDeflected !== undefined && pDeflected[i] === 1;
      const isHopping =
        isDeflected && pDeflectP !== undefined && pDeflectP[i]! > 0 && pDeflectP[i]! < 1;
      const isSettling =
        isDeflected &&
        pPrevX !== undefined &&
        pPrevZ !== undefined &&
        (Math.abs(presents.posX[i]! - pPrevX[i]!) > 1e-4 ||
          Math.abs(presents.posZ[i]! - pPrevZ[i]!) > 1e-4);
      const isDeflectedMoving = isHopping || isSettling;
      const px =
        isDeflectedMoving && pPrevX !== undefined
          ? lerp(pPrevX[i]!, presents.posX[i]!, t)
          : presents.posX[i]!;
      const py =
        isDeflectedMoving && pPrevY !== undefined
          ? lerp(pPrevY[i]!, presents.posY[i]!, t)
          : presents.posY[i]!;
      const pz =
        isDeflectedMoving && pPrevZ !== undefined
          ? lerp(pPrevZ[i]!, presents.posZ[i]!, t)
          : presents.posZ[i]!;
      const def = getPresentDef(presents.defIds[i]!) ?? PRESENT_COMMON;
      const aheadDist = glowStrength > 0 ? (px - skX) * trailFwdX + (pz - skZ) * trailFwdZ : 0;
      const presentGlowStrength =
        activeLoot > 0.02 && glowStrength > 0 && aheadDist >= -8.0 ? glowStrength * activeLoot : 0;
      const totalClearance = isDeflectedMoving
        ? Math.max(0, py - this.presentShadowY[i]!)
        : this.presentAirClearance[i]! +
          evaluatePresentHoverClearance(
            def,
            presents.bobPhase[i]!,
            simState.elapsedSec,
            presentGlowStrength,
            resolvedBagFull,
          );
      this.pushShadow(
        px, this.presentShadowY[i]!, pz,
        this.presentNormX[i]!, this.presentNormY[i]!, this.presentNormZ[i]!,
        PRESENT_VISUAL_METRICS[def.tier].shadowRadiusM * lerp(1.0, 0.86, resolvedBagFull),
        totalClearance,
        totalClearance <= 0.05 ? 0.48 : 0.44,
      );
    }

    this.instancedMesh.count = this.activeCount;
    if (this.activeCount > 0) {
      markAttributeUploadRange(this.instancedMesh.instanceMatrix, 0, this.activeCount * 16);
      markAttributeUploadRange(this.shadowAlphaAttr, 0, this.activeCount);
    }
  }

  reset(): void {
    this.activeCount = 0;
    this.instancedMesh.count = 0;
    this.lastPresentWorldGen = -1;
    this.lastPresentRebase = -1;
    this.lastPresentFieldRev = -1;
    this.lastPresentFieldRef = undefined;
    this.lastPresentCount = -1;
    this.lastPresentChecksum = NaN;
    this.lastPresentDeckCount = -1;
    this.lastPresentDeckChecksum = NaN;
    this.fallbackChildCache.reset();
  }
}
