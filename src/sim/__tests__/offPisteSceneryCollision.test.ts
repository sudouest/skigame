import { describe, expect, it } from 'vitest';
import { getSkierDef } from '../../content/characters';
import { FIXED_DT } from '../../core/fixedLoop';
import {
  createMutablePlayerIntent,
  createSurfaceSample,
  SceneryCellStore,
  type HeadlessSceneryItem,
} from '../contracts';
import { SkiSimulation } from '../skiSimulation';

interface LocatedSceneryItem {
  readonly wx: number;
  readonly wy: number;
  readonly wz: number;
  readonly item: Readonly<HeadlessSceneryItem>;
}

function populateWindowAroundSkier(sim: SkiSimulation): void {
  const st = sim.getState();
  for (let i = 0; i < 40; i++) {
    st.scenery.streamVisualCells(
      st.trailWindow,
      st.mountainField,
      st.currSkier.posX,
      st.currSkier.posZ,
      0,
      -1,
      50,
    );
    if (st.scenery.queuedCellCount === 0 && st.scenery.activeCellCount > 0) {
      break;
    }
  }
  expect(st.scenery.queuedCellCount).toBe(0);
}

function findOffPisteItem(
  sim: SkiSimulation,
  predicate: (item: Readonly<HeadlessSceneryItem>) => boolean,
): LocatedSceneryItem {
  const st = sim.getState();
  let found: LocatedSceneryItem | null = null;
  st.scenery.forEachActiveVisualItem((ox, oy, oz, item) => {
    if (found !== null) return false;
    const wx = ox + item.localX;
    const wy = oy + item.localY;
    const wz = oz + item.localZ;
    const surf = sim.sampleSurface(wx, wz);
    if (surf.pisteWeight < 0.25 && Math.abs(surf.x) < surf.halfWidth + 24 && predicate(item)) {
      found = { wx, wy, wz, item: { ...item } };
      return false;
    }
    return true;
  });
  if (found === null) {
    throw new Error('Expected to find matching off-piste scenery item');
  }
  return found;
}

function placeSkierAt(
  sim: SkiSimulation,
  wx: number,
  wy: number,
  wz: number,
  vx = 0,
  vy = 0,
  vz = -14,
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
  st.currSkier.velX = vx;
  st.currSkier.velY = vy;
  st.currSkier.velZ = vz;
  st.currSkier.speed = Math.hypot(vx, vy, vz);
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

function seedCarriedPresents(sim: SkiSimulation, count: number): void {
  const st = sim.getState() as unknown as {
    carriedCount: number;
    carriedPresentDefIds: string[];
    carriedPresentPoints: Int32Array;
    carriedPresentTimeSec: Int16Array;
    carriedPresentGlowing: Uint8Array;
  };
  st.carriedCount = count;
  for (let i = 0; i < count; i++) {
    st.carriedPresentDefIds[i] = 'gift_common';
    st.carriedPresentPoints[i] = 50;
    st.carriedPresentTimeSec[i] = 1;
    st.carriedPresentGlowing[i] = 0;
  }
}

describe('Off-piste scenery collision (headless shared SceneryCellStore)', () => {
  it('incurs zero scenery cell generation while staying on-piste', () => {
    const sim = new SkiSimulation({ seed: 4242, startStageId: 'sunny-blue' });
    try {
      const intent = createMutablePlayerIntent();
      for (let t = 0; t < 120; t++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
      }
      expect(sim.getState().scenery.cellsPopulatedTotal).toBe(0);
    } finally {
      sim.dispose();
    }
  });

  it('wipes out with helicopter airlift on pine trunk while clearing wider foliage', () => {
    const sim = new SkiSimulation({ seed: 777, startStageId: 'sunny-blue' });
    try {
      populateWindowAroundSkier(sim);
      const st = sim.getState();
      const populatedBefore = st.scenery.cellsPopulatedTotal;
      const pine = findOffPisteItem(
        sim,
        (it) => it.species === 'pine_green' || it.species === 'pine_frosted',
      );
      const skierR = getSkierDef(st.skierId)!.stats.collisionRadius;
      const events: Array<{ hazardId: string; effect: string }> = [];
      sim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
        events.push({ hazardId: ev.hazardId, effect: ev.effect });
      });

      const intent = createMutablePlayerIntent();
      const sideOffset = pine.item.collisionRadius + skierR + 0.45;
      placeSkierAt(sim, pine.wx + sideOffset, pine.wy, pine.wz + 0.5, 0, 0, -14);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      expect(events).toHaveLength(0);
      expect(st.scenery.cellsPopulatedTotal).toBe(populatedBefore);

      placeSkierAt(sim, pine.wx, pine.wy, pine.wz + 0.4, 0, 0, -16);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      expect(st.scenery.cellsPopulatedTotal).toBe(populatedBefore);
      expect(events).toEqual([{ hazardId: 'off_piste_pine', effect: 'wipeout' }]);
      expect(st.skierState).toBe('wipeout');
      expect(st.airlift.active).toBe(true);
    } finally {
      sim.dispose();
    }
  });

  it('stumbles on small alpine_rock with no double-stumble latch, re-triggers on re-entry, and clears on jump', () => {
    const sim = new SkiSimulation({ seed: 777, startStageId: 'icy-black' });
    try {
      populateWindowAroundSkier(sim);
      const rock = findOffPisteItem(sim, (it) => it.species === 'alpine_rock');
      const st = sim.getState();
      const events: Array<{ hazardId: string; effect: string; presentsDropped: number }> = [];
      sim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
        events.push({
          hazardId: ev.hazardId,
          effect: ev.effect,
          presentsDropped: ev.presentsDropped,
        });
      });

      const intent = createMutablePlayerIntent();
      seedCarriedPresents(sim, 3);

      placeSkierAt(
        sim,
        rock.wx,
        rock.wy + rock.item.collisionHeight + 0.6,
        rock.wz,
        0,
        0,
        0,
      );
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      expect(events).toHaveLength(0);

      placeSkierAt(sim, rock.wx, rock.wy, rock.wz + 0.35, 0, 0, -14);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      expect(events).toEqual([
        { hazardId: 'off_piste_rock', effect: 'stumble', presentsDropped: 1 },
      ]);
      expect(st.skierState).toBe('skiing');
      expect(st.airlift.active).toBe(false);
      expect(st.carriedCount).toBe(2);
      expect(st.currSkier.speed).toBeGreaterThan(4);

      placeSkierAt(sim, rock.wx, rock.wy, rock.wz, 0, 0, 0);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      expect(events).toHaveLength(1);

      placeSkierAt(sim, rock.wx + 5.0, rock.wy, rock.wz, 0, 0, 0);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      placeSkierAt(sim, rock.wx, rock.wy, rock.wz + 0.3, 0, 0, -14);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      expect(events).toHaveLength(2);
      expect(events[1]!.hazardId).toBe('off_piste_rock');
    } finally {
      sim.dispose();
    }
  });

  it('wipes out with helicopter airlift on rock_crag and passes freely through snow_shrub', () => {
    const cragSim = new SkiSimulation({ seed: 777, startStageId: 'icy-black' });
    try {
      populateWindowAroundSkier(cragSim);
      const crag = findOffPisteItem(cragSim, (it) => it.species === 'rock_crag');
      const st = cragSim.getState();
      const events: Array<{ hazardId: string; effect: string }> = [];
      cragSim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
        events.push({ hazardId: ev.hazardId, effect: ev.effect });
      });
      placeSkierAt(cragSim, crag.wx, crag.wy, crag.wz + 0.3, 0, 0, -16);
      cragSim.savePreviousPoses();
      cragSim.step(FIXED_DT, createMutablePlayerIntent());
      expect(events).toEqual([{ hazardId: 'off_piste_crag', effect: 'wipeout' }]);
      expect(st.skierState).toBe('wipeout');
      expect(st.airlift.active).toBe(true);
    } finally {
      cragSim.dispose();
    }

    const shrubSim = new SkiSimulation({ seed: 777, startStageId: 'powder-bowl' });
    try {
      populateWindowAroundSkier(shrubSim);
      const shrub = findOffPisteItem(shrubSim, (it) => it.species === 'snow_shrub');
      const st = shrubSim.getState();
      const events: Array<{ hazardId: string; effect: string }> = [];
      shrubSim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
        events.push({ hazardId: ev.hazardId, effect: ev.effect });
      });
      placeSkierAt(shrubSim, shrub.wx, shrub.wy, shrub.wz + 0.3, 0, 0, -14);
      shrubSim.savePreviousPoses();
      shrubSim.step(FIXED_DT, createMutablePlayerIntent());
      expect(events).toHaveLength(0);
      expect(st.skierState).toBe('skiing');
    } finally {
      shrubSim.dispose();
    }
  });

  it('bounds headless non-visual collision cache to <= 16 cells across > 20 cells', () => {
    const headlessSim = new SkiSimulation({ seed: 555, startStageId: 'icy-black' });
    try {
      const st = headlessSim.getState();
      const store = st.scenery as SceneryCellStore;
      for (let i = 0; i < 24; i++) {
        store.ensureCollisionCell(i, 0, st.trailWindow, st.mountainField);
      }
      expect(store.queuedCellCount).toBe(0);
      expect(store.cachedCellCount).toBeLessThanOrEqual(16);
    } finally {
      headlessSim.dispose();
    }
  });

  it('adopts demand-populated collision cells into visual window with zero regeneration', () => {
    const sim = new SkiSimulation({ seed: 777, startStageId: 'icy-black' });
    try {
      const st = sim.getState();
      const store = st.scenery as SceneryCellStore;
      expect(store.cellsPopulatedTotal).toBe(0);

      // Demand-populate cell (0, -1) before streaming visual window
      store.ensureCollisionCell(0, -1, st.trailWindow, st.mountainField);
      expect(store.cellsPopulatedTotal).toBe(1);
      expect(store.activeCellCount).toBe(0);
      const revBefore = store.sceneryRevision;

      populateWindowAroundSkier(sim);
      // 81 cells total in 9x9 window; cell (0, -1) must be adopted with zero regeneration
      expect(store.activeCellCount).toBe(81);
      expect(store.cellsPopulatedTotal).toBe(81);
      expect(store.sceneryRevision).toBeGreaterThan(revBefore);
    } finally {
      sim.dispose();
    }
  });

  it('catches high-speed swept tunneling across a pine trunk and applies badger stumbleGuard on alpine_rock', () => {
    const sim = new SkiSimulation({ seed: 777, startStageId: 'sunny-blue' });
    try {
      populateWindowAroundSkier(sim);
      const pine = findOffPisteItem(
        sim,
        (it) => it.species === 'pine_green' || it.species === 'pine_frosted',
      );
      const st = sim.getState();
      const skierR = getSkierDef(st.skierId)!.stats.collisionRadius;
      const combinedR = pine.item.collisionRadius + skierR;
      const events: string[] = [];
      sim.eventBus.on('PLAYER_WIPEOUT', (ev) => events.push(`${ev.hazardId}:${ev.effect}`));

      // Start outside trunk (+Z) and step fast enough in one tick to finish outside (-Z)
      const startZ = pine.wz + combinedR + 0.25;
      placeSkierAt(sim, pine.wx, pine.wy, startZ, 0, 0, -240);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, createMutablePlayerIntent());
      expect(Math.abs(startZ - pine.wz)).toBeGreaterThan(combinedR);
      expect(Math.abs(st.currSkier.posZ - pine.wz)).toBeGreaterThan(combinedR);
      expect(events).toEqual(['off_piste_pine:wipeout']);
    } finally {
      sim.dispose();
    }

    const badgerSim = new SkiSimulation({
      seed: 777,
      startStageId: 'icy-black',
      skierId: 'skier_badger',
    });
    try {
      populateWindowAroundSkier(badgerSim);
      const rock = findOffPisteItem(badgerSim, (it) => it.species === 'alpine_rock');
      const st = badgerSim.getState();
      const events: Array<{ hazardId: string; effect: string; presentsDropped: number }> = [];
      badgerSim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
        events.push({
          hazardId: ev.hazardId,
          effect: ev.effect,
          presentsDropped: ev.presentsDropped,
        });
      });
      seedCarriedPresents(badgerSim, 3);
      placeSkierAt(badgerSim, rock.wx, rock.wy, rock.wz + 0.35, 0, 0, -14);
      badgerSim.savePreviousPoses();
      badgerSim.step(FIXED_DT, createMutablePlayerIntent());
      expect(events).toEqual([
        { hazardId: 'off_piste_rock', effect: 'stumble', presentsDropped: 0 },
      ]);
      expect(st.carriedCount).toBe(3);
      expect(st.skierState).toBe('skiing');
      // ~12 m/s after off-piste snow drag * 0.742 stumbleGuard retention = ~8.87 m/s (vs ~7.0 m/s unguarded)
      expect(st.currSkier.speed).toBeGreaterThan(8.5);
    } finally {
      badgerSim.dispose();
    }
  });

  it('invalidates overlapping boundary cells when a landmark sits within groundR outside the cell', () => {
    const sim = new SkiSimulation({ seed: 777, startStageId: 'sunny-blue' });
    try {
      const st = sim.getState();
      const store = st.scenery as SceneryCellStore;
      store.streamVisualCells(st.trailWindow, st.mountainField, 0, 0, 0, -1, 50);
      for (let i = 0; i < 40 && store.queuedCellCount > 0; i++) {
        store.streamVisualCells(st.trailWindow, st.mountainField, 0, 0, 0, -1, 50);
      }
      expect(store.queuedCellCount).toBe(0);

      // Register initial landmark signature
      store.invalidateForLandmarkChange(st.trailWindow, st.mountainField);
      // Place a lookahead landmark 3.2m outside cell x=0 edge with clearanceRadius=2.5 (overlap via +1.5 pad)
      const boundaryWin = {
        ...st.trailWindow,
        lookaheadLandmarks: [
          {
            id: 'lm_boundary_pad',
            kind: 'deliveryLandmark' as const,
            segmentId: 999,
            s: 0,
            x: 0,
            worldX: -3.2 - st.mountainField.originOffsetX,
            worldY: 0,
            worldZ: 16 - st.mountainField.originOffsetZ,
            yawRad: 0,
            clearanceRadius: 2.5,
            visual: { kind: 'procedural' as const, preset: 'cabin' as const, palette: ['#7f4f24'] },
          },
        ],
      };
      store.invalidateForLandmarkChange(boundaryWin, st.mountainField);
      expect(store.queuedCellCount).toBeGreaterThan(0);
    } finally {
      sim.dispose();
    }
  });
});
