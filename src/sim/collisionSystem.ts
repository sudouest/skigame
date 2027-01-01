import type { EventBus } from '../core/eventBus';
import { clamp, lerp, smoothstep } from '../core/math';
import { SeededRng } from '../core/rng';
import { SpatialGrid } from '../core/spatialGrid';
import { getCreatureDef } from '../content/creatures';
import { getDeliveryZoneDef } from '../content/deliveryZones';
import type { GameplayTuning, RecoveryAndRescueTuning } from '../content/gameplayTuning';
import { getHazardDef } from '../content/hazards';
import { DEFAULT_PRESENT_ID, getPresentDef, PRESENT_COMMON } from '../content/presents';
import {
  OFF_PISTE_COLLISION_PISTE_WEIGHT_MAX,
  OFF_PISTE_MAX_COLLIDER_RADIUS_M,
  resolveOffPisteImpactSpec,
} from '../content/sceneryRules';
import type { SkierDef } from '../content/types';
import {
  SCENERY_CELL_SIZE_M,
  STRUCTURE_DROPS_ALL,
  STRUCTURE_RECOVERY_LOCAL,
  createDeckSurfaceOut,
  createMountainSampleOut,
  evaluateDeckSurfaceAt,
  type SceneryCellStore,
  type SimEventMap,
  type SurfaceSample,
  type TerrainFieldView,
  type TrailWindowView,
} from './contracts';
import type { EntityPools } from './entityPools';
import type { WorldContactSolver } from './physics/worldContactSolver';
import type { MutableSkierPose, PhysicsStepOutcome } from './skiPhysics';

export type WipeoutRecoveryMode = 'local' | 'safeX';

/**
 * Resolves effective wipeout tumble duration from skier stats, airlift rescue tuning,
 * optional canyon/steep-rock tumble override, and `stumbleGuard` scaling.
 */
export function resolveWipeoutDurationSec(
  skierDef: SkierDef,
  rr: RecoveryAndRescueTuning,
  isAirliftRescue: boolean,
  tumbleDurationOverrideSec?: number,
): number {
  const validOverrideSec =
    tumbleDurationOverrideSec !== undefined &&
    Number.isFinite(tumbleDurationOverrideSec) &&
    tumbleDurationOverrideSec > 0
      ? tumbleDurationOverrideSec
      : undefined;
  const baseDurationSec =
    validOverrideSec !== undefined
      ? validOverrideSec
      : isAirliftRescue
        ? rr.airliftTumbleSec
        : skierDef.stats.wipeoutRecoverySec;
  return skierDef.perk?.type === 'stumbleGuard'
    ? baseDurationSec * rr.stumbleGuardWipeoutRecoveryScale
    : baseDurationSec;
}

export interface CollisionSimState {
  skierState: 'skiing' | 'wipeout' | 'recovering' | 'airlift';
  readonly currSkier: MutableSkierPose;
  readonly surfaceSample: SurfaceSample;
  wipeoutTimerSec: number;
  wipeoutDurationSec: number;
  invulnerableTimerSec: number;
  wipeoutInvulnerable: boolean;
  score: number;
  goldenGlowRemainingSec: number;
  activeGoldenGlowMultiplier: number;
  carriedCount: number;
  maxCarryCapacity: number;
  readonly carriedPresentDefIds: string[];
  readonly carriedPresentPoints: Int32Array;
  readonly carriedPresentTimeSec: Int16Array;
  readonly carriedPresentGlowing: Uint8Array;
  pendingDeliveryPoints: number;
  pendingDeliveryTimeSec: number;
  deliveredTotal: number;
  goldenPickupsTotal: number;
}

export interface CollisionSystemDeps {
  readonly state: CollisionSimState;
  readonly pools: EntityPools;
  readonly sceneryStore: SceneryCellStore;
  readonly trailWindow: TrailWindowView;
  readonly mountainField: TerrainFieldView;
  readonly contactSolver: WorldContactSolver;
  readonly eventBus: EventBus<SimEventMap>;
  readonly gameplayTuning: GameplayTuning;
  readonly initialSeed: number | string;
  readonly initialSkierDef: SkierDef;
  readonly applyDeliveryTimeBonus: (
    baseTimeSumSec: number,
    deliverCount: number,
    clockBonusPerGift: number,
  ) => number;
  readonly onWipeoutStarted: (
    recoveryMode: WipeoutRecoveryMode,
    tumbleDurationOverrideSec?: number,
  ) => void;
}

/**
 * Pure headless collision, pickup, delivery, slalom-gate, fork-bumper, and impact
 * subsystem owned by `SkiSimulation`. Pre-allocates all event payloads and spatial
 * grid visitor closures so hot-loop checks allocate zero heap objects.
 */
export class CollisionSystem {
  private readonly state: CollisionSimState;
  private readonly pools: EntityPools;
  private readonly sceneryStore: SceneryCellStore;
  private readonly trailWindow: TrailWindowView;
  private readonly mountainField: TerrainFieldView;
  private readonly contactSolver: WorldContactSolver;
  private readonly eventBus: EventBus<SimEventMap>;
  private readonly gameplayTuning: GameplayTuning;
  private readonly applyDeliveryTimeBonus: CollisionSystemDeps['applyDeliveryTimeBonus'];
  private readonly onWipeoutStarted: CollisionSystemDeps['onWipeoutStarted'];

  private readonly hazardGrid = new SpatialGrid<number>(16);
  private readonly presentGrid = new SpatialGrid<number>(16);
  private scatterRng: SeededRng;
  private skierDef: SkierDef;
  private hitHazardIndex = -1;
  private lastOffPisteStumbleCellKey = -1;
  private lastOffPisteStumbleItemIdx = -1;
  private lastOffPisteStumblePopSeq = -1;

  private readonly evPickup = {
    presentDefId: '',
    worldX: 0,
    worldY: 0,
    worldZ: 0,
    lockedPoints: 0,
    timeBonusSec: 0,
    isGlowing: false,
    carriedCount: 0,
    maxCapacity: 0,
  };
  private readonly evPickupBlocked = {
    presentDefId: '',
    worldX: 0,
    worldY: 0,
    worldZ: 0,
    skierX: 0,
    skierY: 0,
    skierZ: 0,
    deflectDirX: 1,
    deflectDirZ: 0,
    carriedCount: 0,
    maxCapacity: 0,
  };
  private readonly deflectSampleScratch = createMountainSampleOut();
  private readonly deflectDeckScratch = createDeckSurfaceOut();
  private readonly evDelivered = {
    deliveryZoneId: '',
    countDelivered: 0,
    pointsAwarded: 0,
    totalScore: 0,
    timeBonusSec: 0,
    worldX: 0,
    worldY: 0,
    worldZ: 0,
  };
  private readonly evGoldenGlow: {
    source: 'slalom_gate';
    durationSec: number;
    pointMultiplier: number;
    worldX: number;
    worldY: number;
    worldZ: number;
  };
  private readonly evWipeout: {
    hazardId: string;
    effect: 'wipeout' | 'stumble';
    presentsDropped: number;
    worldX: number;
    worldY: number;
    worldZ: number;
    recoverySec: number;
  } = {
    hazardId: '',
    effect: 'wipeout',
    presentsDropped: 0,
    worldX: 0,
    worldY: 0,
    worldZ: 0,
    recoverySec: 0,
  };

  // Pre-bound collision visitor closures (zero hot-loop closure allocation)
  private readonly visitHazardCollision = (idx: number, _distSq: number): boolean | void => {
    if (this.hitHazardIndex >= 0) return false;
    if (this.pools.hazards.triggered[idx] !== 0) return;

    const hx = this.pools.hazards.posX[idx]!;
    const hy = this.pools.hazards.posY[idx]!;
    const hz = this.pools.hazards.posZ[idx]!;
    const hr = this.pools.hazards.radius[idx]!;
    const hh = this.pools.hazards.height[idx]!;
    const dx = this.state.currSkier.posX - hx;
    const dz = this.state.currSkier.posZ - hz;
    const combinedR = this.skierDef.stats.collisionRadius + hr;

    if (dx * dx + dz * dz <= combinedR * combinedR) {
      const clearance = this.state.currSkier.posY - Math.max(hy, this.state.surfaceSample.groundY);
      if (clearance <= hh) {
        this.hitHazardIndex = idx;
        return false;
      }
    }
  };

  private readonly visitHazardRecoveryPush = (idx: number, _distSq: number): void => {
    const curr = this.state.currSkier;
    const hx = this.pools.hazards.posX[idx]!;
    const hy = this.pools.hazards.posY[idx]!;
    const hz = this.pools.hazards.posZ[idx]!;
    const hr = this.pools.hazards.radius[idx]!;
    const hh = this.pools.hazards.height[idx]!;
    const clearance = curr.posY - Math.max(hy, this.state.surfaceSample.groundY);
    if (clearance > hh + 0.5) return;

    const dx = curr.posX - hx;
    const dz = curr.posZ - hz;
    const minClear = hr + this.skierDef.stats.collisionRadius + 0.65;
    const distSq = dx * dx + dz * dz;
    if (distSq >= minClear * minClear) return;

    // Push cross-slope laterally beside the hazard so standing up clears its downhill path
    const rawTx = this.state.surfaceSample.tangentX;
    const rawTz = this.state.surfaceSample.tangentZ;
    const tLen = Math.hypot(rawTx, rawTz);
    const tx = tLen > 1e-4 ? rawTx / tLen : 0;
    const tz = tLen > 1e-4 ? rawTz / tLen : -1;
    const rx = -tz;
    const rz = tx;

    const along = dx * tx + dz * tz;
    const lat = dx * rx + dz * rz;
    const side =
      Math.abs(lat) > 0.15 ? (lat >= 0 ? 1 : -1) : this.state.surfaceSample.x >= 0 ? -1 : 1;
    const targetClear = hr + this.skierDef.stats.collisionRadius + 0.85;
    const neededLat = Math.sqrt(
      Math.max(0, targetClear * targetClear - Math.min(along * along, targetClear * targetClear * 0.5)),
    );
    const finalLat = Math.max(Math.abs(lat), neededLat) * side;

    curr.posX = hx + along * tx + finalLat * rx;
    curr.posZ = hz + along * tz + finalLat * rz;
  };

  private readonly visitPresentPickup = (idx: number, _distSq: number): void => {
    if (this.pools.presents.collected[idx] !== 0) return;
    const defId = this.pools.presents.defIds[idx];
    if (!defId) return;
    const def = getPresentDef(defId);
    if (!def) return;

    const px = this.pools.presents.posX[idx]!;
    const py = this.pools.presents.posY[idx]!;
    const pz = this.pools.presents.posZ[idx]!;
    const dx = this.state.currSkier.posX - px;
    const dz = this.state.currSkier.posZ - pz;
    const r = def.pickupRadius * this.computeEffectivePickupRadiusScale();

    const skierCenterY = this.state.currSkier.posY + 0.85;
    const presentCenterY = py + 0.35;
    if (dx * dx + dz * dz <= r * r && Math.abs(skierCenterY - presentCenterY) <= 1.45) {
      if (this.state.maxCarryCapacity > 0 && this.state.carriedCount >= this.state.maxCarryCapacity) {
        if (this.pools.presents.deflected[idx] !== 0) return;
        this.deflectBlockedPresent(idx, def.id, px, py, pz);
        return;
      }

      this.pools.presents.collected[idx] = 1;
      const isGlowing = this.state.goldenGlowRemainingSec > 0;
      const glowMult = isGlowing ? Math.max(1, this.state.activeGoldenGlowMultiplier) : 1;
      const lockedPoints = Math.round(def.basePoints * glowMult);
      const timeBonusSec = def.timeBonusSec;
      const slot = this.state.carriedCount++;
      this.state.carriedPresentDefIds[slot] = def.id;
      this.state.carriedPresentPoints[slot] = lockedPoints;
      this.state.carriedPresentTimeSec[slot] = timeBonusSec;
      this.state.carriedPresentGlowing[slot] = isGlowing ? 1 : 0;
      this.state.pendingDeliveryPoints += lockedPoints;
      this.state.pendingDeliveryTimeSec += timeBonusSec;
      if (isGlowing) {
        this.state.goldenPickupsTotal++;
      }

      this.evPickup.presentDefId = def.id;
      this.evPickup.worldX = px;
      this.evPickup.worldY = py;
      this.evPickup.worldZ = pz;
      this.evPickup.lockedPoints = lockedPoints;
      this.evPickup.timeBonusSec = timeBonusSec;
      this.evPickup.isGlowing = isGlowing;
      this.evPickup.carriedCount = this.state.carriedCount;
      this.evPickup.maxCapacity = this.state.maxCarryCapacity;
      this.eventBus.emit('PRESENT_PICKED_UP', this.evPickup);
    }
  };

  private deflectBlockedPresent(
    idx: number,
    defId: string,
    px: number,
    py: number,
    pz: number,
  ): void {
    const curr = this.state.currSkier;
    const h = curr.headingRad;
    const fwdX = -Math.sin(h);
    const fwdZ = -Math.cos(h);
    const rightX = Math.cos(h);
    const rightZ = -Math.sin(h);

    const lat = (px - curr.posX) * rightX + (pz - curr.posZ) * rightZ;
    const side = Math.abs(lat) > 0.15 ? (lat >= 0 ? 1 : -1) : (idx & 1) === 0 ? 1 : -1;
    const sideDist = 2.6 + (idx % 3) * 0.25;
    const fwdDist = clamp(curr.speed * 0.06, 0.5, 1.4);

    const targetX = px + rightX * side * sideDist + fwdX * fwdDist;
    const targetZ = pz + rightZ * side * sideDist + fwdZ * fwdDist;

    this.mountainField.evaluate(targetX, targetZ, this.deflectSampleScratch);
    let landY = this.deflectSampleScratch.heightY;
    let landNx = this.deflectSampleScratch.normalX;
    let landNy = this.deflectSampleScratch.normalY;
    let landNz = this.deflectSampleScratch.normalZ;

    if (
      this.pools.decks.count > 0 &&
      evaluateDeckSurfaceAt(targetX, targetZ, py, this.pools.decks, this.deflectDeckScratch, 0.35, 25.0) &&
      (!Number.isFinite(landY) || this.deflectDeckScratch.heightY >= landY)
    ) {
      landY = this.deflectDeckScratch.heightY;
      landNx = this.deflectDeckScratch.normalX;
      landNy = this.deflectDeckScratch.normalY;
      landNz = this.deflectDeckScratch.normalZ;
    }

    if (!Number.isFinite(landY)) {
      landY = py;
      landNx = 0;
      landNy = 1;
      landNz = 0;
    }

    const arcHeight = 0.68;
    const durationSec = clamp(0.34 + Math.max(0, py - landY) * 0.06, 0.34, 0.54);
    const spinRate = side * 14.0;
    this.pools.presents.triggerDeflect(
      idx,
      targetX,
      landY,
      targetZ,
      landNx,
      landNy,
      landNz,
      arcHeight,
      durationSec,
      spinRate,
    );
    // Index the landing coordinates so emptying the bag lets the player collect near its new outer edge.
    this.presentGrid.insert(idx, targetX, targetZ, 2.8);

    const dx = targetX - px;
    const dz = targetZ - pz;
    const dLen = Math.hypot(dx, dz);
    this.evPickupBlocked.presentDefId = defId;
    this.evPickupBlocked.worldX = px;
    this.evPickupBlocked.worldY = py;
    this.evPickupBlocked.worldZ = pz;
    this.evPickupBlocked.skierX = curr.posX;
    this.evPickupBlocked.skierY = curr.posY;
    this.evPickupBlocked.skierZ = curr.posZ;
    this.evPickupBlocked.deflectDirX = dLen > 1e-4 ? dx / dLen : rightX * side;
    this.evPickupBlocked.deflectDirZ = dLen > 1e-4 ? dz / dLen : rightZ * side;
    this.evPickupBlocked.carriedCount = this.state.carriedCount;
    this.evPickupBlocked.maxCapacity = this.state.maxCarryCapacity;
    this.eventBus.emit('PRESENT_PICKUP_BLOCKED', this.evPickupBlocked);
  }

  constructor(deps: CollisionSystemDeps) {
    this.state = deps.state;
    this.pools = deps.pools;
    this.sceneryStore = deps.sceneryStore;
    this.trailWindow = deps.trailWindow;
    this.mountainField = deps.mountainField;
    this.contactSolver = deps.contactSolver;
    this.eventBus = deps.eventBus;
    this.gameplayTuning = deps.gameplayTuning;
    this.applyDeliveryTimeBonus = deps.applyDeliveryTimeBonus;
    this.onWipeoutStarted = deps.onWipeoutStarted;
    this.scatterRng = new SeededRng(deps.initialSeed);
    this.skierDef = deps.initialSkierDef;
    this.evGoldenGlow = {
      source: 'slalom_gate',
      durationSec: deps.gameplayTuning.goldenGlow.durationSec,
      pointMultiplier: deps.gameplayTuning.goldenGlow.pointMultiplier,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
    };
  }

  setSkierDef(skierDef: SkierDef): void {
    this.skierDef = skierDef;
  }

  resetForWorld(runSeed: number | string): void {
    this.scatterRng = new SeededRng(runSeed);
    this.hazardGrid.clear();
    this.presentGrid.clear();
    this.hitHazardIndex = -1;
    this.lastOffPisteStumbleCellKey = -1;
    this.lastOffPisteStumbleItemIdx = -1;
    this.lastOffPisteStumblePopSeq = -1;
  }

  indexSegmentRange(startHazard: number, startPresent: number): void {
    for (let i = startHazard; i < this.pools.hazards.count; i++) {
      this.hazardGrid.insert(
        i,
        this.pools.hazards.posX[i]!,
        this.pools.hazards.posZ[i]!,
        this.pools.hazards.radius[i]!,
      );
    }
    for (let i = startPresent; i < this.pools.presents.count; i++) {
      this.presentGrid.insert(
        i,
        this.pools.presents.posX[i]!,
        this.pools.presents.posZ[i]!,
        2.8,
      );
    }
  }

  rebuildSpatialGrids(): void {
    this.hazardGrid.clear();
    for (let i = 0; i < this.pools.hazards.count; i++) {
      this.hazardGrid.insert(
        i,
        this.pools.hazards.posX[i]!,
        this.pools.hazards.posZ[i]!,
        this.pools.hazards.radius[i]!,
      );
    }
    this.presentGrid.clear();
    for (let i = 0; i < this.pools.presents.count; i++) {
      if (this.pools.presents.collected[i] !== 0) continue;
      this.presentGrid.insert(
        i,
        this.pools.presents.posX[i]!,
        this.pools.presents.posZ[i]!,
        2.8,
      );
    }
  }

  shiftOrigin(dx: number, dz: number): void {
    this.hazardGrid.shiftOrigin(dx, dz);
    this.presentGrid.shiftOrigin(dx, dz);
  }

  recomputePendingTotals(): void {
    let pts = 0;
    let timeSec = 0;
    for (let i = 0; i < this.state.carriedCount; i++) {
      const p = this.state.carriedPresentPoints[i] ?? 0;
      const t = this.state.carriedPresentTimeSec[i] ?? 0;
      if (p > 0 || t > 0) {
        pts += p;
        timeSec += t;
      } else {
        const def =
          getPresentDef(this.state.carriedPresentDefIds[i] || DEFAULT_PRESENT_ID) ?? PRESENT_COMMON;
        pts += def.basePoints;
        timeSec += def.timeBonusSec;
      }
    }
    this.state.pendingDeliveryPoints = pts;
    this.state.pendingDeliveryTimeSec = timeSec;
  }

  findOverlappingStructure(
    wx: number,
    wy: number,
    wz: number,
    extraRadius: number,
    recoveryModeFilter?: number,
  ): number {
    const structures = this.pools.structures;
    const skierHeight = this.skierDef.stats.skierHeight;
    for (let i = 0; i < structures.count; i++) {
      if (recoveryModeFilter !== undefined && structures.recoveryModes[i] !== recoveryModeFilter) {
        continue;
      }
      const sx = structures.posX[i]!;
      const sy = structures.posY[i]!;
      const sz = structures.posZ[i]!;
      const maxR = structures.boundingRadius[i]! + extraRadius;
      const dx = wx - sx;
      const dz = wz - sz;
      if (dx * dx + dz * dz > maxR * maxR) continue;

      const height = structures.height[i]!;
      const skirt = structures.skirtDepth[i]!;
      if (wy > sy + height + 0.1 || wy + skierHeight < sy - skirt) continue;

      const yaw = structures.yawRad[i]!;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const localX = dx * cosY - dz * sinY;
      const localZ = dx * sinY + dz * cosY;
      const hw = structures.halfWidth[i]!;
      const hd = structures.halfDepth[i]!;
      const cx = clamp(localX, -hw, hw);
      const cz = clamp(localZ, -hd, hd);
      const rx = localX - cx;
      const rz = localZ - cz;
      if (rx * rx + rz * rz <= extraRadius * extraRadius) {
        return i;
      }
    }
    return -1;
  }

  nudgeClearOfNearbyHazards(curr: { posX: number; posZ: number }): void {
    for (let pass = 0; pass < 2; pass++) {
      this.hazardGrid.forEachInRadius(
        curr.posX,
        curr.posZ,
        3.8,
        this.visitHazardRecoveryPush,
      );
    }
  }

  handlePhysicsOutcomeImpacts(outcome: Readonly<PhysicsStepOutcome>): boolean {
    if (outcome.wallImpactKind === 'wall_crash' && outcome.hitStructureIndex < 0) {
      this.triggerImpact('wall_crash', 'wipeout', 'all', 0.15, 'safeX');
      return true;
    }
    if (outcome.wallImpactKind === 'wall_scrape' && outcome.hitStructureIndex < 0) {
      this.triggerImpact('wall_scrape', 'stumble', 1, 0.6, 'local');
      return false;
    }
    if (outcome.landingImpactKind === 'hard_landing_wipeout') {
      this.triggerImpact('hard_landing', 'wipeout', 'all', 0.15, 'local');
      return true;
    }
    if (outcome.landingImpactKind === 'hard_landing_stumble' && outcome.hitStructureIndex < 0) {
      this.triggerImpact('hard_landing', 'stumble', 1, 0.58, 'local');
      return false;
    }
    return false;
  }

  stepActiveCollisions(
    prevX: number,
    prevY: number,
    prevZ: number,
    outcome: Readonly<PhysicsStepOutcome>,
  ): void {
    this.processSlalomGates(prevX, prevY, prevZ);
    this.checkPresentPickups();
    this.checkDeliveryZones();
    const hitStructure = this.checkSolidStructureCollisions(outcome.hitStructureIndex);
    if (!hitStructure && this.state.invulnerableTimerSec <= 0) {
      this.checkObstacleAndCreatureCollisions(
        prevX,
        prevY,
        prevZ,
        outcome.hitHazardIndex,
        outcome.hitCreatureIndex,
      );
    }
  }

  triggerImpact(
    hazardId: string,
    effect: 'wipeout' | 'stumble',
    presentsDropped: number | 'all',
    speedRetention: number,
    recoveryMode: WipeoutRecoveryMode,
    tumbleDurationOverrideSec?: number,
  ): void {
    const curr = this.state.currSkier;
    const hasStumbleGuard = this.skierDef.perk?.type === 'stumbleGuard';
    const guardVal = hasStumbleGuard ? Math.round(this.skierDef.perk!.value) : 0;
    const dropCount =
      effect === 'wipeout' || presentsDropped === 'all'
        ? this.state.carriedCount
        : Math.min(
            this.state.carriedCount,
            hasStumbleGuard ? Math.max(0, presentsDropped - guardVal) : presentsDropped,
          );
    const effectiveRetention =
      hasStumbleGuard && effect === 'stumble'
        ? speedRetention + (0.94 - speedRetention) * 0.45
        : speedRetention;

    for (let k = 0; k < dropCount; k++) {
      const giftIdx = --this.state.carriedCount;
      const giftId = this.state.carriedPresentDefIds[giftIdx] || DEFAULT_PRESENT_ID;
      this.state.carriedPresentDefIds[giftIdx] = '';
      this.state.carriedPresentPoints[giftIdx] = 0;
      this.state.carriedPresentTimeSec[giftIdx] = 0;
      this.state.carriedPresentGlowing[giftIdx] = 0;
      const angle = this.scatterRng.nextRange(0, Math.PI * 2);
      const dist = this.scatterRng.nextRange(2.8, 6.2);
      this.pools.tossedPresents.spawnArc(
        giftId,
        1,
        curr.posX,
        curr.posY + 1.05,
        curr.posZ,
        curr.posX + Math.cos(angle) * dist,
        curr.groundY + 0.35,
        curr.posZ + Math.sin(angle) * dist,
        2.45,
        0.92,
        0,
      );
    }
    if (dropCount > 0) {
      this.recomputePendingTotals();
    }

    // Scale ALL THREE 3D velocity components together (#23 M2: prevents unscaled velY slams after stumble)
    curr.velX *= effectiveRetention;
    curr.velY *= effectiveRetention;
    curr.velZ *= effectiveRetention;
    curr.speed = Math.hypot(curr.velX, curr.velY, curr.velZ);
    this.contactSolver.teleportCharacter(
      curr.posX,
      curr.posY,
      curr.posZ,
      curr.velX,
      curr.velY,
      curr.velZ,
    );

    if (effect === 'stumble') {
      this.state.invulnerableTimerSec = this.gameplayTuning.recoveryAndRescue.stumbleInvulnerableSec;
      this.state.wipeoutInvulnerable = false;
      this.evWipeout.hazardId = hazardId;
      this.evWipeout.effect = 'stumble';
      this.evWipeout.presentsDropped = dropCount;
      this.evWipeout.worldX = curr.posX;
      this.evWipeout.worldY = curr.posY;
      this.evWipeout.worldZ = curr.posZ;
      this.evWipeout.recoverySec = 0;
      this.eventBus.emit('PLAYER_WIPEOUT', this.evWipeout);
      return;
    }

    // Full cartoon wipeout (local tumble or off-trail helicopter rescue tumble)
    curr.tuckAmount = 0;
    curr.poling = false;
    this.state.skierState = 'wipeout';
    const rr = this.gameplayTuning.recoveryAndRescue;
    const isAirliftRescue = recoveryMode === 'safeX';
    const validOverrideSec =
      tumbleDurationOverrideSec !== undefined &&
      Number.isFinite(tumbleDurationOverrideSec) &&
      tumbleDurationOverrideSec > 0
        ? tumbleDurationOverrideSec
        : undefined;
    this.state.wipeoutDurationSec = resolveWipeoutDurationSec(
      this.skierDef,
      rr,
      isAirliftRescue,
      validOverrideSec,
    );
    this.state.wipeoutTimerSec = this.state.wipeoutDurationSec;

    this.onWipeoutStarted(recoveryMode, validOverrideSec);

    this.evWipeout.hazardId = hazardId;
    this.evWipeout.effect = 'wipeout';
    this.evWipeout.presentsDropped = dropCount;
    this.evWipeout.worldX = curr.posX;
    this.evWipeout.worldY = curr.posY;
    this.evWipeout.worldZ = curr.posZ;
    this.evWipeout.recoverySec = this.state.wipeoutDurationSec;
    this.eventBus.emit('PLAYER_WIPEOUT', this.evWipeout);
  }

  private computeHighSpeedRadiusFactor(): number {
    const h = this.skierDef.handling;
    const highScale = h.highSpeedRadiusScale ?? 1.0;
    if (Math.abs(highScale - 1.0) < 1e-4) return 1.0;
    const startSpd = h.highSpeedRadiusStartMps ?? 28;
    const fullSpd = h.highSpeedRadiusFullMps ?? 44;
    return lerp(1.0, highScale, smoothstep(startSpd, fullSpd, this.state.currSkier.speed));
  }

  private computeEffectivePickupRadiusScale(): number {
    const perkScale =
      this.skierDef.perk?.type === 'pickupMagnet' ? this.skierDef.perk.value : 1.0;
    return (
      this.skierDef.handling.pickupRadiusScale *
      perkScale *
      this.computeHighSpeedRadiusFactor()
    );
  }

  private computeEffectiveDeliveryRadiusScale(): number {
    return this.skierDef.handling.deliveryRadiusScale * this.computeHighSpeedRadiusFactor();
  }

  private checkPresentPickups(): void {
    const queryR = 3.2 * Math.max(1.0, this.computeEffectivePickupRadiusScale());
    this.presentGrid.forEachInRadius(
      this.state.currSkier.posX,
      this.state.currSkier.posZ,
      queryR,
      this.visitPresentPickup,
    );
  }

  checkDeliveryZones(): void {
    if (this.state.carriedCount <= 0) return;

    const sx = this.state.currSkier.posX;
    const sy = this.state.currSkier.posY;
    const sz = this.state.currSkier.posZ;
    const zones = this.pools.deliveryZones;
    const delScale = this.computeEffectiveDeliveryRadiusScale();

    for (let i = 0; i < zones.count; i++) {
      if (zones.active[i] === 0) continue;
      const zx = zones.posX[i]!;
      const zy = zones.posY[i]!;
      const zz = zones.posZ[i]!;
      const dx = sx - zx;
      const dz = sz - zz;
      const rad = zones.radius[i]! * delScale;
      const halfLen = zones.lengthM[i]! > 0 ? zones.lengthM[i]! * 0.5 * delScale : rad;
      if (dx * dx + dz * dz > rad * rad + halfLen * halfLen) continue;

      const yaw = zones.yawRad[i]!;
      const fwdX = -Math.sin(yaw);
      const fwdZ = -Math.cos(yaw);
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);
      const localLong = Math.abs(dx * fwdX + dz * fwdZ);
      const localLat = Math.abs(dx * rightX + dz * rightZ);

      if (localLat <= rad && localLong <= halfLen) {
        const defId = zones.defIds[i];
        const def = defId ? getDeliveryZoneDef(defId) : undefined;
        if (!def) continue;

        const maxAccept =
          def.maxAcceptCount === 'all' ? this.state.carriedCount : def.maxAcceptCount;
        const deliverCount = Math.min(this.state.carriedCount, maxAccept);
        if (deliverCount <= 0) continue;

        // Sum exact locked gift points & base whole-second daylight bonuses
        let lockedPointsSum = 0;
        let baseTimeSumSec = 0;
        for (let k = 0; k < deliverCount; k++) {
          const giftIdx = this.state.carriedCount - 1 - k;
          const giftId = this.state.carriedPresentDefIds[giftIdx] || DEFAULT_PRESENT_ID;
          const giftDef = getPresentDef(giftId) ?? PRESENT_COMMON;
          const lockedPts = this.state.carriedPresentPoints[giftIdx] ?? 0;
          const lockedTime = this.state.carriedPresentTimeSec[giftIdx] ?? 0;
          lockedPointsSum += lockedPts > 0 ? lockedPts : giftDef.basePoints;
          baseTimeSumSec += lockedTime > 0 ? lockedTime : giftDef.timeBonusSec;

          this.state.carriedPresentDefIds[giftIdx] = '';
          this.state.carriedPresentPoints[giftIdx] = 0;
          this.state.carriedPresentTimeSec[giftIdx] = 0;
          this.state.carriedPresentGlowing[giftIdx] = 0;

          this.pools.tossedPresents.spawnArc(
            giftId,
            0,
            sx,
            sy + 1.15,
            sz,
            zx + (k - deliverCount * 0.5) * 0.35,
            zy + 0.9,
            zz,
            2.6 + k * 0.15,
            0.46,
            k * 0.045,
          );
        }

        this.state.carriedCount -= deliverCount;
        this.state.deliveredTotal += deliverCount;
        this.recomputePendingTotals();

        const pointsAwarded = lockedPointsSum;
        this.state.score += pointsAwarded;

        const clockBonusPerGift =
          this.skierDef.perk?.type === 'daylightClock'
            ? Math.round(this.skierDef.perk.value)
            : 0;
        const appliedTimeBonus = this.applyDeliveryTimeBonus(
          baseTimeSumSec,
          deliverCount,
          clockBonusPerGift,
        );

        zones.deliveredCount[i] = deliverCount;
        zones.active[i] = 0;
        zones.celebratingTimer[i] = 2.5;

        this.evDelivered.deliveryZoneId = def.id;
        this.evDelivered.countDelivered = deliverCount;
        this.evDelivered.pointsAwarded = pointsAwarded;
        this.evDelivered.totalScore = this.state.score;
        this.evDelivered.timeBonusSec = appliedTimeBonus;
        this.evDelivered.worldX = zx;
        this.evDelivered.worldY = zy;
        this.evDelivered.worldZ = zz;
        this.eventBus.emit('PRESENT_DELIVERED', this.evDelivered);
        return;
      }
    }
  }

  checkSolidStructureCollisions(sweptStructureIndex: number): boolean {
    const curr = this.state.currSkier;
    // Solid Landmark Structures (buildings, lantern posts, gate uprights: swept Jolt contact + OBB overlap fallback; never disabled)
    const structures = this.pools.structures;
    let hitStructIdx = sweptStructureIndex;
    if (hitStructIdx < 0 || hitStructIdx >= structures.count) {
      hitStructIdx = this.findOverlappingStructure(
        curr.posX,
        curr.posY,
        curr.posZ,
        this.skierDef.stats.collisionRadius,
      );
    }
    if (hitStructIdx >= 0) {
      if (!(this.state.wipeoutInvulnerable && this.state.invulnerableTimerSec > 0)) {
        const defId = structures.defIds[hitStructIdx] || 'building';
        const effect = structures.lethalFlags[hitStructIdx] !== 0 ? 'wipeout' : 'stumble';
        const rawDropped = structures.presentsDropped[hitStructIdx];
        const dropped: number | 'all' =
          rawDropped === undefined || rawDropped === STRUCTURE_DROPS_ALL ? 'all' : rawDropped;
        const retain = structures.speedRetention[hitStructIdx] ?? 0;
        const recoveryMode: WipeoutRecoveryMode =
          structures.recoveryModes[hitStructIdx] === STRUCTURE_RECOVERY_LOCAL ? 'local' : 'safeX';
        this.triggerImpact(defId, effect, dropped, retain, recoveryMode);
      }
      return true;
    }
    return false;
  }

  private checkObstacleAndCreatureCollisions(
    prevX: number,
    prevY: number,
    prevZ: number,
    sweptHazardIndex: number,
    sweptCreatureIndex: number,
  ): void {
    const curr = this.state.currSkier;

    // 1. Prefer swept Jolt CharacterVirtual hazard contact (anti-tunneling at 36 m/s),
    // falling back to SpatialGrid overlap for direct test teleports
    this.hitHazardIndex = -1;
    if (
      sweptHazardIndex >= 0 &&
      sweptHazardIndex < this.pools.hazards.count &&
      this.pools.hazards.triggered[sweptHazardIndex] === 0
    ) {
      this.hitHazardIndex = sweptHazardIndex;
    } else {
      this.hazardGrid.forEachInRadius(
        curr.posX,
        curr.posZ,
        this.skierDef.stats.collisionRadius + 2.5,
        this.visitHazardCollision,
      );
    }

    if (this.hitHazardIndex >= 0) {
      const idx = this.hitHazardIndex;
      const defId = this.pools.hazards.defIds[idx];
      const def = defId ? getHazardDef(defId) : undefined;
      this.pools.hazards.triggered[idx] = 1;
      if (def) {
        this.triggerImpact(
          def.id,
          def.impact.effect === 'stumble' ? 'stumble' : 'wipeout',
          def.impact.presentsDropped,
          def.impact.speedRetention,
          'local',
        );
        return;
      }
    }

    // 2. World-space Patrolling Creatures (swept Jolt contact + overlap fallback)
    const creatures = this.pools.creatures;
    if (sweptCreatureIndex >= 0 && sweptCreatureIndex < creatures.count) {
      const defId = creatures.defIds[sweptCreatureIndex];
      const def = defId ? getCreatureDef(defId) : undefined;
      if (def) {
        this.triggerImpact(
          def.id,
          def.impact.effect === 'stumble' ? 'stumble' : 'wipeout',
          def.impact.presentsDropped,
          def.impact.speedRetention,
          'local',
        );
        return;
      }
    }
    for (let i = 0; i < creatures.count; i++) {
      const cx = creatures.posX[i]!;
      const cz = creatures.posZ[i]!;
      const cr = creatures.radius[i]!;
      const ch = creatures.height[i]!;
      const dx = curr.posX - cx;
      const dz = curr.posZ - cz;
      const combinedR = this.skierDef.stats.collisionRadius + cr;

      if (dx * dx + dz * dz <= combinedR * combinedR) {
        const clearance = curr.posY - Math.max(creatures.groundY[i]!, this.state.surfaceSample.groundY);
        if (clearance <= ch) {
          const defId = creatures.defIds[i];
          const def = defId ? getCreatureDef(defId) : undefined;
          if (def) {
            this.triggerImpact(
              def.id,
              def.impact.effect === 'stumble' ? 'stumble' : 'wipeout',
              def.impact.presentsDropped,
              def.impact.speedRetention,
              'local',
            );
            return;
          }
        }
      }
    }

    // 3. Lazy off-piste scenery collisions (zero cost on groomed piste; reads shared SceneryCellStore)
    if (
      this.state.skierState === 'skiing' ||
      this.state.skierState === 'recovering'
    ) {
      this.checkOffPisteSceneryCollisions(prevX, prevY, prevZ);
    }
  }

  private checkOffPisteSceneryCollisions(prevX: number, prevY: number, prevZ: number): void {
    if (this.state.surfaceSample.pisteWeight >= OFF_PISTE_COLLISION_PISTE_WEIGHT_MAX) {
      this.lastOffPisteStumbleCellKey = -1;
      this.lastOffPisteStumbleItemIdx = -1;
      this.lastOffPisteStumblePopSeq = -1;
      return;
    }

    this.sceneryStore.invalidateForFieldChange(this.mountainField);
    this.sceneryStore.invalidateForLandmarkChange(this.trailWindow, this.mountainField);

    const curr = this.state.currSkier;
    const sx = curr.posX;
    const sy = curr.posY;
    const sz = curr.posZ;
    const stepDx = sx - prevX;
    const stepDy = sy - prevY;
    const stepDz = sz - prevZ;
    const stepLenSq = stepDx * stepDx + stepDz * stepDz;
    const skierR = this.skierDef.stats.collisionRadius;
    const skierH = this.skierDef.stats.skierHeight;
    const pad = skierR + OFF_PISTE_MAX_COLLIDER_RADIUS_M;
    const ox = this.mountainField.originOffsetX;
    const oz = this.mountainField.originOffsetZ;

    const minAbsX = Math.min(prevX, sx) + ox - pad;
    const maxAbsX = Math.max(prevX, sx) + ox + pad;
    const minAbsZ = Math.min(prevZ, sz) + oz - pad;
    const maxAbsZ = Math.max(prevZ, sz) + oz + pad;
    const minCx = Math.floor(minAbsX / SCENERY_CELL_SIZE_M);
    const maxCx = Math.floor(maxAbsX / SCENERY_CELL_SIZE_M);
    const minCz = Math.floor(minAbsZ / SCENERY_CELL_SIZE_M);
    const maxCz = Math.floor(maxAbsZ / SCENERY_CELL_SIZE_M);

    let latchStillOverlapping = false;
    let bestT = Infinity;
    let bestDistSq = Infinity;
    let bestWipeout = false;
    let bestSpecies: 'pine_green' | 'pine_frosted' | 'rock_crag' | 'alpine_rock' | 'snow_shrub' = 'snow_shrub';
    let bestCellKey = -1;
    let bestItemIdx = -1;
    let bestPopSeq = -1;

    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const rec = this.sceneryStore.ensureCollisionCell(
          cx,
          cz,
          this.trailWindow,
          this.mountainField,
        );
        const cellOx = rec.originX;
        const cellOy = rec.originY;
        const cellOz = rec.originZ;
        const count = rec.itemCount;
        for (let i = 0; i < count; i++) {
          const item = rec.items[i]!;
          if (item.collisionEffect === 'none' || item.collisionRadius <= 0) continue;

          const ix = cellOx + item.localX;
          const iy = cellOy + item.localY;
          const iz = cellOz + item.localZ;
          const combinedR = skierR + item.collisionRadius;
          const rSq = combinedR * combinedR;
          const relX = prevX - ix;
          const relZ = prevZ - iz;
          const c = relX * relX + relZ * relZ - rSq;
          let tEnter = -1;
          let distSq = relX * relX + relZ * relZ;
          if (c <= 0) {
            tEnter = 0;
          } else if (stepLenSq > 1e-8) {
            const b = relX * stepDx + relZ * stepDz;
            if (b < 0) {
              const disc = b * b - stepLenSq * c;
              if (disc >= 0) {
                const candidateT = (-b - Math.sqrt(disc)) / stepLenSq;
                if (candidateT >= 0 && candidateT <= 1) {
                  tEnter = candidateT;
                  const nearX = prevX + stepDx * tEnter;
                  const nearZ = prevZ + stepDz * tEnter;
                  distSq = (ix - nearX) * (ix - nearX) + (iz - nearZ) * (iz - nearZ);
                }
              }
            }
          }
          if (tEnter < 0) continue;
          const nearY = prevY + stepDy * tEnter;
          if (nearY > iy + item.collisionHeight || nearY + skierH < iy - 0.5) continue;

          if (
            item.collisionEffect === 'stumble' &&
            rec.key === this.lastOffPisteStumbleCellKey &&
            i === this.lastOffPisteStumbleItemIdx &&
            rec.populationSeq === this.lastOffPisteStumblePopSeq
          ) {
            latchStillOverlapping = true;
            continue;
          }

          const isWipeout = item.collisionEffect === 'wipeout';
          if (
            tEnter < bestT - 1e-4 ||
            (Math.abs(tEnter - bestT) <= 1e-4 &&
              ((isWipeout && !bestWipeout) ||
                (isWipeout === bestWipeout && distSq < bestDistSq)))
          ) {
            bestT = tEnter;
            bestDistSq = distSq;
            bestWipeout = isWipeout;
            bestSpecies = item.species;
            bestCellKey = rec.key;
            bestItemIdx = i;
            bestPopSeq = rec.populationSeq;
          }
        }
      }
    }

    if (!latchStillOverlapping) {
      this.lastOffPisteStumbleCellKey = -1;
      this.lastOffPisteStumbleItemIdx = -1;
      this.lastOffPisteStumblePopSeq = -1;
    }

    if (bestCellKey < 0) return;

    const spec = resolveOffPisteImpactSpec(bestSpecies);
    if (!spec) return;
    if (spec.effect === 'stumble') {
      this.lastOffPisteStumbleCellKey = bestCellKey;
      this.lastOffPisteStumbleItemIdx = bestItemIdx;
      this.lastOffPisteStumblePopSeq = bestPopSeq;
    }
    this.triggerImpact(
      spec.hazardId,
      spec.effect,
      spec.presentsDropped,
      spec.speedRetention,
      spec.recoveryMode,
    );
  }

  private activateGoldenGlow(
    source: 'slalom_gate',
    worldX: number,
    worldY: number,
    worldZ: number,
    gatePointMultiplier: number,
  ): void {
    const durationSec = this.gameplayTuning.goldenGlow.durationSec;
    const nextMult =
      Number.isFinite(gatePointMultiplier) && gatePointMultiplier >= 1
        ? gatePointMultiplier
        : this.gameplayTuning.goldenGlow.pointMultiplier;
    this.state.activeGoldenGlowMultiplier = nextMult;
    this.state.goldenGlowRemainingSec = durationSec;
    this.evGoldenGlow.source = source;
    this.evGoldenGlow.durationSec = durationSec;
    this.evGoldenGlow.pointMultiplier = nextMult;
    this.evGoldenGlow.worldX = worldX;
    this.evGoldenGlow.worldY = worldY;
    this.evGoldenGlow.worldZ = worldZ;
    this.eventBus.emit('GOLDEN_GLOW_ACTIVATED', this.evGoldenGlow);
  }

  private processSlalomGates(prevX: number, _prevY: number, prevZ: number): void {
    const gates = this.pools.slalomGates;
    const curr = this.state.currSkier;
    const sx = curr.posX;
    const sy = curr.posY;
    const sz = curr.posZ;
    const stepDx = sx - prevX;
    const stepDz = sz - prevZ;
    const stepLenSq = stepDx * stepDx + stepDz * stepDz;
    const stepLen = Math.sqrt(stepLenSq);
    const hitR = this.skierDef.stats.collisionRadius + 0.35;
    const hitRSq = hitR * hitR;
    const skierH = this.skierDef.stats.skierHeight;

    for (let i = 0; i < gates.count; i++) {
      if (gates.markerStyle[i] === 1) continue;
      const gx = gates.posX[i]!;
      const gy = gates.posY[i]!;
      const gz = gates.posZ[i]!;
      const halfW = gates.halfWidth[i]!;
      const maxR = halfW + 6.0 + stepLen;
      const cdx = sx - gx;
      const cdz = sz - gz;
      if (cdx * cdx + cdz * cdz > maxR * maxR) continue;
      const lY = gates.leftPosY[i]!;
      const rY = gates.rightPosY[i]!;
      const minGateY = Math.min(gy, lY, rY);
      const maxGateY = Math.max(gy, lY, rY);
      if (sy < minGateY - 1.5 || sy > maxGateY + 5.5) continue;

      const yaw = gates.yawRad[i]!;
      const fwdX = -Math.sin(yaw);
      const fwdZ = -Math.cos(yaw);
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);

      if (gates.passed[i] === 0) {
        const prevLong = (prevX - gx) * fwdX + (prevZ - gz) * fwdZ;
        const currLong = cdx * fwdX + cdz * fwdZ;
        if (prevLong <= 0.25 && currLong >= 0 && currLong > prevLong) {
          const t = clamp(-prevLong / Math.max(1e-4, currLong - prevLong), 0, 1);
          const prevLat = (prevX - gx) * rightX + (prevZ - gz) * rightZ;
          const currLat = cdx * rightX + cdz * rightZ;
          const crossLat = lerp(prevLat, currLat, t);
          if (Math.abs(crossLat) <= halfW + 0.55) {
            gates.passed[i] = 1;
            this.activateGoldenGlow(
              'slalom_gate',
              gx,
              gy,
              gz,
              gates.pointMultiplier[i]!,
            );
          }
        }
      }

      // Visual-only spring-back pole brush check (runs regardless of passed state; zero gameplay impact)
      for (let side = 0; side <= 1; side++) {
        const pY = side === 0 ? lY : rY;
        if (sy > pY + 3.1 || sy + skierH < pY - 0.5) continue;
        const sideSign = side === 0 ? -1 : 1;
        const px = gx + sideSign * rightX * halfW;
        const pz = gz + sideSign * rightZ * halfW;
        let t = 0;
        if (stepLenSq > 1e-8) {
          t = clamp(((px - prevX) * stepDx + (pz - prevZ) * stepDz) / stepLenSq, 0, 1);
        }
        const nearX = prevX + stepDx * t;
        const nearZ = prevZ + stepDz * t;
        const ex = px - nearX;
        const ez = pz - nearZ;
        if (ex * ex + ez * ez <= hitRSq) {
          let dirX: number;
          let dirZ: number;
          if (curr.speed >= 1.0 && (curr.velX * curr.velX + curr.velZ * curr.velZ) > 1e-4) {
            dirX = curr.velX;
            dirZ = curr.velZ;
          } else {
            dirX = px - sx;
            dirZ = pz - sz;
          }
          const localDirX = dirX * rightX + dirZ * rightZ;
          const localDirZ = -(dirX * fwdX + dirZ * fwdZ);
          gates.triggerPoleBend(i, side as 0 | 1, localDirX, localDirZ, curr.speed);
        }
      }
    }
  }
}
