import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { getSkierDef } from '../../../content/characters';
import {
  FROSTED_TREE_VARIANT_PROPORTIONS,
  GREEN_TREE_VARIANT_PROPORTIONS,
  SHRUB_VARIANT_PROPORTIONS,
} from '../../../content/sceneryRules';
import { EventBus } from '../../../core/eventBus';
import { FIXED_DT } from '../../../core/fixedLoop';
import {
  createMutablePlayerIntent,
  createSurfaceSample,
  SceneryCellStore,
  type HeadlessSceneryItem,
  type SimEventMap,
} from '../../../sim/contracts';
import { SkiSimulation } from '../../../sim/skiSimulation';
import { computeOffPisteRockScale, ROCK_ARCHETYPE_METRICS } from '../models/rockModels';
import { ThreeRenderer } from '../renderer';
import { SceneryCellStreamer } from '../sceneryCellStreamer';
import {
  FROSTED_TREE_FRAMES,
  GREEN_TREE_FRAMES,
  SHRUB_FRAMES,
} from '../spriteAtlas';

function warmUpRendererScenery(sim: SkiSimulation, renderer: ThreeRenderer): void {
  const st = sim.getState();
  for (let i = 0; i < 40; i++) {
    renderer.sync(st, 1.0, FIXED_DT, 50, false);
    if (st.scenery.queuedCellCount === 0 && st.scenery.activeCellCount > 0) {
      break;
    }
  }
  expect(st.scenery.queuedCellCount).toBe(0);
}

function placeSkierAt(
  sim: SkiSimulation,
  wx: number,
  wy: number,
  wz: number,
  vz = -16,
): void {
  const st = sim.getState() as unknown as {
    currSkier: {
      posX: number;
      posY: number;
      posZ: number;
      velX: number;
      velY: number;
      velZ: number;
      speed: number;
      headingRad: number;
      grounded: boolean;
    };
    prevSkier: {
      posX: number;
      posY: number;
      posZ: number;
      velX: number;
      velY: number;
      velZ: number;
      speed: number;
      headingRad: number;
      grounded: boolean;
    };
    surfaceSample: ReturnType<typeof createSurfaceSample>;
    skierState: 'skiing' | 'wipeout' | 'recovering' | 'airlift';
    invulnerableTimerSec: number;
    wipeoutTimerSec: number;
    awaitingStartPushOff: boolean;
  };
  const s = sim.sampleSurface(wx, wz);
  st.awaitingStartPushOff = false;
  st.skierState = 'skiing';
  st.invulnerableTimerSec = 0;
  st.wipeoutTimerSec = 0;
  st.currSkier.posX = wx;
  st.currSkier.posY = wy;
  st.currSkier.posZ = wz;
  st.currSkier.velX = 0;
  st.currSkier.velY = 0;
  st.currSkier.velZ = vz;
  st.currSkier.speed = Math.abs(vz);
  st.currSkier.headingRad = 0;
  st.currSkier.grounded = true;
  Object.assign(st.prevSkier, st.currSkier);
  st.surfaceSample.segmentId = s.segmentId;
  st.surfaceSample.s = s.s;
  st.surfaceSample.x = s.x;
  st.surfaceSample.halfWidth = s.halfWidth;
  st.surfaceSample.pisteWeight = s.pisteWeight;
  st.surfaceSample.groundY = s.groundY;
  st.surfaceSample.normalX = s.normalX;
  st.surfaceSample.normalY = s.normalY;
  st.surfaceSample.normalZ = s.normalZ;
  st.surfaceSample.onPiste = s.onPiste;
  st.surfaceSample.inChasmZone = s.inChasmZone;
  st.surfaceSample.valid = s.valid;
}

describe('Off-piste scenery render/collision shared-store parity', () => {
  it('generates each cell once between ThreeRenderer and CollisionSystem and matches pine visuals 1:1', () => {
    const sim = new SkiSimulation({ seed: 777, startStageId: 'sunny-blue' });
    const bus = new EventBus<SimEventMap>();
    const renderer = new ThreeRenderer(null, bus, undefined, { headless: true });
    try {
      warmUpRendererScenery(sim, renderer);
      const st = sim.getState();
      const populatedBefore = st.scenery.cellsPopulatedTotal;
      expect(populatedBefore).toBeGreaterThan(0);

      let pineX = 0;
      let pineY = 0;
      let pineZ = 0;
      let pineW = 0;
      let foundVisual = false;
      renderer.sceneryStreamer.forEachActiveScenery((ox, oy, oz, item) => {
        if (foundVisual || item.kind !== 'billboard') return true;
        if (item.frame !== 'pine_green' && !item.frame.startsWith('tree_')) return true;
        const wx = ox + item.localX;
        const wy = oy + item.localY;
        const wz = oz + item.localZ;
        const surf = sim.sampleSurface(wx, wz);
        if (surf.pisteWeight < 0.25 && Math.abs(surf.x) < surf.halfWidth + 24) {
          pineX = wx;
          pineY = wy;
          pineZ = wz;
          pineW = item.width;
          foundVisual = true;
          return false;
        }
        return true;
      });
      expect(foundVisual).toBe(true);

      let headlessMatch: HeadlessSceneryItem | null = null;
      st.scenery.forEachActiveVisualItem((ox, oy, oz, item) => {
        if (
          Math.abs(ox + item.localX - pineX) < 1e-4 &&
          Math.abs(oy + item.localY - pineY) < 1e-4 &&
          Math.abs(oz + item.localZ - pineZ) < 1e-4
        ) {
          headlessMatch = { ...item };
          return false;
        }
        return true;
      });
      expect(headlessMatch).not.toBeNull();
      expect(headlessMatch!.width).toBeCloseTo(pineW, 5);

      const skierR = getSkierDef(st.skierId)!.stats.collisionRadius;
      const events: Array<{ hazardId: string; effect: string }> = [];
      sim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
        events.push({ hazardId: ev.hazardId, effect: ev.effect });
      });

      const intent = createMutablePlayerIntent();
      placeSkierAt(sim, pineX + headlessMatch!.collisionRadius + skierR + 0.45, pineY, pineZ + 0.5, -14);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      expect(events).toHaveLength(0);
      expect(st.scenery.cellsPopulatedTotal).toBe(populatedBefore);

      placeSkierAt(sim, pineX, pineY, pineZ + 0.4, -16);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      expect(st.scenery.cellsPopulatedTotal).toBe(populatedBefore);
      expect(events).toEqual([{ hazardId: 'off_piste_pine', effect: 'wipeout' }]);
      expect(st.airlift.active).toBe(true);
    } finally {
      renderer.dispose();
      sim.dispose();
    }
  });

  it('shifts shared scenery origins exactly once across WORLD_REBASED with ThreeRenderer attached', () => {
    const sim = new SkiSimulation({ seed: 777, startStageId: 'icy-black' });
    const bus = new EventBus<SimEventMap>();
    const renderer = new ThreeRenderer(null, bus, undefined, { headless: true });
    try {
      warmUpRendererScenery(sim, renderer);
      const st = sim.getState();

      let beforeX = 0;
      let beforeY = 0;
      let beforeZ = 0;
      let found = false;
      renderer.sceneryStreamer.forEachActiveScenery((ox, oy, oz, item) => {
        if (found) return false;
        const wx = ox + item.localX;
        const wy = oy + item.localY;
        const wz = oz + item.localZ;
        if (wx > 25 && wx < 95 && Math.abs(wz + 40) < 60) {
          beforeX = wx;
          beforeY = wy;
          beforeZ = wz;
          found = true;
          return false;
        }
        return true;
      });
      expect(found).toBe(true);

      const preOffsetX = st.rebase.offsetX;
      const preOffsetY = st.rebase.offsetY;
      const preOffsetZ = st.rebase.offsetZ;
      const prePopCount = st.scenery.cellsPopulatedTotal;

      // Cross rebase threshold while invulnerable so no new collision cells populate at x=129
      const stMut = st as unknown as {
        currSkier: { posX: number; posY: number; posZ: number };
        invulnerableTimerSec: number;
      };
      stMut.currSkier.posX = 129;
      stMut.invulnerableTimerSec = 1.0;
      sim.savePreviousPoses();
      sim.step(FIXED_DT, createMutablePlayerIntent());
      expect(st.scenery.cellsPopulatedTotal).toBe(prePopCount);

      const dx = st.rebase.offsetX - preOffsetX;
      const dy = st.rebase.offsetY - preOffsetY;
      const dz = st.rebase.offsetZ - preOffsetZ;
      expect(Math.abs(dx)).toBeGreaterThan(100);

      renderer.sync(st, 1.0, FIXED_DT, 50, false);

      let foundShifted = false;
      renderer.sceneryStreamer.forEachActiveScenery((ox, oy, oz, item) => {
        if (
          Math.abs(ox + item.localX - (beforeX - dx)) < 1e-3 &&
          Math.abs(oy + item.localY - (beforeY - dy)) < 1e-3 &&
          Math.abs(oz + item.localZ - (beforeZ - dz)) < 1e-3
        ) {
          foundShifted = true;
          return false;
        }
        return true;
      });
      expect(foundShifted).toBe(true);
    } finally {
      renderer.dispose();
      sim.dispose();
    }
  });

  it('keeps sprite proportion arrays aligned 1:1, rock collider heights matched to clamped 3D meshes, and streamer revisions monotonic across store swaps', () => {
    expect(GREEN_TREE_FRAMES.length).toBe(GREEN_TREE_VARIANT_PROPORTIONS.length);
    expect(FROSTED_TREE_FRAMES.length).toBe(FROSTED_TREE_VARIANT_PROPORTIONS.length);
    expect(SHRUB_FRAMES.length).toBe(SHRUB_VARIANT_PROPORTIONS.length);

    // Rock visual height parity with computeOffPisteRockScale
    const sim = new SkiSimulation({ seed: 777, startStageId: 'icy-black' });
    const scaleOut = new THREE.Vector3();
    try {
      const st = sim.getState();
      for (let i = 0; i < 40; i++) {
        st.scenery.streamVisualCells(st.trailWindow, st.mountainField, 0, 0, 0, -1, 50);
        if (st.scenery.queuedCellCount === 0) break;
      }
      let checkedRocks = 0;
      st.scenery.forEachActiveVisualItem((_ox, _oy, _oz, item) => {
        if (item.species !== 'alpine_rock' && item.species !== 'rock_crag') return true;
        computeOffPisteRockScale(item.rockArchetype, item.width, item.height, scaleOut);
        const renderedH = scaleOut.y * ROCK_ARCHETYPE_METRICS[item.rockArchetype].canonicalHeight;
        const ratio = item.species === 'rock_crag' ? 0.88 : 0.85;
        expect(item.collisionHeight).toBeCloseTo(renderedH * ratio, 5);
        checkedRocks++;
        return true;
      });
      expect(checkedRocks).toBeGreaterThan(5);
    } finally {
      sim.dispose();
    }

    // Equal-revision store swap must still bump SceneryCellStreamer.sceneryRevision
    const storeA = new SceneryCellStore({ managedBySimulation: true });
    const storeB = new SceneryCellStore({ managedBySimulation: true });
    expect(storeA.sceneryRevision).toBe(storeB.sceneryRevision);
    const streamer = new SceneryCellStreamer();
    const r0 = streamer.sceneryRevision;
    streamer.attachStore(storeA);
    const r1 = streamer.sceneryRevision;
    expect(r1).toBeGreaterThan(r0);
    streamer.attachStore(storeB);
    const r2 = streamer.sceneryRevision;
    expect(r2).toBeGreaterThan(r1);
    streamer.attachStore(storeB);
    expect(streamer.sceneryRevision).toBe(r2);
    streamer.detachAndClearOwned();
    expect(streamer.sceneryRevision).toBeGreaterThan(r2);
  });
});
