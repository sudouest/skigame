import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createStubSimState, createStubTerrainField } from '../../../test/simTestFixtures';
import {
  DeliveryZoneGlows,
  MAX_DELIVERY_ZONE_GLOWS,
  NIGHT_SPILL_FULL,
  NIGHT_SPILL_START,
} from '../deliveryZoneGlows';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';

function createZonePoolFixture(
  zones: ReadonlyArray<{
    defId: string;
    segmentId?: number;
    x: number;
    y?: number;
    z: number;
    yaw?: number;
    radius: number;
    lengthM?: number;
    active?: number;
    celebratingTimer?: number;
  }>,
) {
  const n = zones.length;
  return {
    count: n,
    capacity: Math.max(1, n),
    defIds: zones.map((z) => z.defId),
    segmentIds: Int32Array.from(zones.map((z) => z.segmentId ?? 1)),
    posX: Float32Array.from(zones.map((z) => z.x)),
    posY: Float32Array.from(zones.map((z) => z.y ?? 0)),
    posZ: Float32Array.from(zones.map((z) => z.z)),
    yawRad: Float32Array.from(zones.map((z) => z.yaw ?? 0)),
    radius: Float32Array.from(zones.map((z) => z.radius)),
    lengthM: Float32Array.from(zones.map((z) => z.lengthM ?? 16)),
    deliveredCount: new Uint16Array(Math.max(1, n)),
    active: Uint8Array.from(zones.map((z) => z.active ?? 1)),
    celebratingTimer: Float32Array.from(zones.map((z) => z.celebratingTimer ?? 0)),
  };
}

describe('DeliveryZoneGlows (night-only candlelight spill)', () => {
  it('constructs headless with one cached tracked mesh and 0 GPU leaks', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();

    const glows = new DeliveryZoneGlows(gfx);
    scene.add(glows.mesh);

    expect(glows.mesh.frustumCulled).toBe(false);
    expect(glows.mesh.castShadow).toBe(false);
    expect(glows.mesh.receiveShadow).toBe(false);
    expect(glows.mesh.visible).toBe(false);
    expect(glows.geometry.drawRange.count).toBe(0);
    expect(NIGHT_SPILL_START).toBeCloseTo(0.24, 2);
    expect(NIGHT_SPILL_FULL).toBeCloseTo(0.68, 2);

    const leakReport = tracker.checkLeaks(20, true, scene);
    expect(leakReport.totalLeaks).toBe(0);

    scene.remove(glows.mesh);
    tracker.disposeAll();
  });

  it('stays hidden with 0 terrain evaluations in daylight and builds cozy night-only pools at dusk/midnight', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const uNightProgress = { value: 0 };
    const glows = new DeliveryZoneGlows(gfx, { uNightProgress });

    let evalCalls = 0;
    const field = createStubTerrainField({
      evaluate(wx, wz, out) {
        evalCalls++;
        out.heightY = 0.25 * wx - 0.1 * wz;
        out.normalX = -0.24;
        out.normalY = 0.96;
        out.normalZ = 0.1;
        return out;
      },
    });

    const zonePool = createZonePoolFixture([
      { defId: 'child_solo', x: 2, z: -40, radius: 6.5, lengthM: 14 },
      { defId: 'village_plaza', x: 6, z: -120, radius: 38, lengthM: 32 },
    ]);

    const state = createStubSimState({
      tickCount: 10,
      carriedCount: 4,
      mountainField: field,
      entities: {
        ...createStubSimState().entities,
        deliveryZones: zonePool,
      },
    });

    // Daylight (0.0 and 0.2) -> completely hidden, zero terrain evaluations
    glows.sync(state, 0.016);
    expect(glows.mesh.visible).toBe(false);
    expect(glows.currentNightSpill).toBe(0);
    expect(evalCalls).toBe(0);

    uNightProgress.value = 0.2;
    glows.sync(state, 0.016);
    expect(glows.mesh.visible).toBe(false);
    expect(glows.currentNightSpill).toBe(0);
    expect(evalCalls).toBe(0);

    // Dusk (0.45) -> fades in smoothly and samples terrain once per vertex (2 * 49 = 98)
    uNightProgress.value = 0.45;
    glows.sync(state, 0.016);
    expect(glows.mesh.visible).toBe(true);
    expect(glows.currentNightSpill).toBeGreaterThan(0.2);
    expect(glows.currentNightSpill).toBeLessThan(0.8);
    expect(glows.activeZoneCount).toBe(2);
    expect(evalCalls).toBe(2 * 49);
    expect(glows.geometry.drawRange.count).toBe(2 * 36 * 6);

    const posAttr = glows.geometry.getAttribute('position') as THREE.BufferAttribute;
    // Zone 0 (child_solo, radius 6.5 <= cap 7.2) conforms to slope height + normal offset
    expect(posAttr.getY(0)).toBeCloseTo(
      0.25 * (2 - 6.5) - 0.1 * (-40 + 7) + 0.96 * 0.06,
      3,
    );
    // Zone 1 (village_plaza, radius 38) is clamped to <= 7.2m cozy lantern spill radius around x=6
    const z1MinX = posAttr.getX(49);
    const z1MaxX = posAttr.getX(49 + 6);
    expect(Math.abs(z1MaxX - z1MinX) * 0.5).toBeLessThanOrEqual(7.3);

    // Full night (1.0) -> full spill, steady-state frames perform 0 terrain evaluations
    uNightProgress.value = 1.0;
    evalCalls = 0;
    glows.sync(state, 0.016);
    glows.sync(state, 0.016);
    expect(glows.currentNightSpill).toBe(1);
    expect(evalCalls).toBe(0);

    // Remains warmly lit after delivery at night (diegetic lantern light, not a HUD ring)
    zonePool.active[0] = 0;
    zonePool.celebratingTimer[0] = 0;
    glows.sync({ ...state, carriedCount: 0 }, 0.016);
    expect(glows.mesh.visible).toBe(true);
    expect(glows.currentNightSpill).toBe(1);

    // Floating-origin rebase rebuilds vertices cleanly in shifted coordinates
    zonePool.posZ[0] = -40 + 128;
    zonePool.posZ[1] = -120 + 128;
    glows.sync(
      {
        ...state,
        rebase: {
          ...state.rebase,
          rebaseCount: 1,
          offsetZ: 128,
          lastDeltaZ: -128,
        },
      },
      0.016,
    );
    expect(evalCalls).toBe(2 * 49);

    // Returning to dawn hides cleanly again
    uNightProgress.value = 0;
    glows.sync(state, 0.016);
    expect(glows.mesh.visible).toBe(false);
    expect(glows.currentNightSpill).toBe(0);

    expect(MAX_DELIVERY_ZONE_GLOWS).toBe(16);
    glows.reset();
    expect(glows.activeZoneCount).toBe(0);
    expect(glows.geometry.drawRange.count).toBe(0);
    expect(glows.mesh.visible).toBe(false);

    tracker.disposeAll();
  });
});
