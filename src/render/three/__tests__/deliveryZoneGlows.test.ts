import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createStubSimState, createStubTerrainField } from '../../../test/simTestFixtures';
import { DeliveryZoneGlows, MAX_DELIVERY_ZONE_GLOWS } from '../deliveryZoneGlows';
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

describe('DeliveryZoneGlows', () => {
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

    const leakReport = tracker.checkLeaks(20, true, scene);
    expect(leakReport.totalLeaks).toBe(0);

    scene.remove(glows.mesh);
    tracker.disposeAll();
  });

  it('builds terrain-conforming geometry, caches steady-state frames, rebuilds on rebase, and caps oversized goal plazas', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const glows = new DeliveryZoneGlows(gfx);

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
      { defId: 'child_solo', x: 2, z: -40, radius: 9.5, lengthM: 20 },
      { defId: 'village_plaza', x: 6, z: -120, radius: 38, lengthM: 32 },
    ]);

    const state = createStubSimState({
      tickCount: 10,
      carriedCount: 3,
      mountainField: field,
      entities: {
        ...createStubSimState().entities,
        deliveryZones: zonePool,
      },
    });

    // First sync samples terrain for every vertex of both zones (2 * 49 = 98)
    glows.sync(state, 0.016);
    expect(glows.mesh.visible).toBe(true);
    expect(glows.activeZoneCount).toBe(2);
    expect(evalCalls).toBe(2 * 49);
    expect(glows.geometry.drawRange.count).toBe(2 * 36 * 6);

    const posAttr = glows.geometry.getAttribute('position') as THREE.BufferAttribute;
    // Zone 0 (child_solo, radius 9.5 <= cap 10.5) conforms to slope height + normal offset
    expect(posAttr.getY(0)).toBeCloseTo(
      0.25 * (2 - 9.5) - 0.1 * (-40 + 10) + 0.96 * 0.06,
      3,
    );
    // Zone 1 (village_plaza, radius 38) is clamped to <= 10.5m lateral half-span around x=6
    const z1MinX = posAttr.getX(49);
    const z1MaxX = posAttr.getX(49 + 6);
    expect(Math.abs(z1MaxX - z1MinX) * 0.5).toBeLessThanOrEqual(10.6);

    // Steady-state frames perform 0 terrain evaluations
    evalCalls = 0;
    glows.sync(state, 0.016);
    glows.sync(state, 0.016);
    expect(evalCalls).toBe(0);

    // Floating-origin rebase rebuilds vertices cleanly in shifted coordinates
    zonePool.posZ[0] = -40 + 128;
    zonePool.posZ[1] = -120 + 128;
    const rebasedState = {
      ...state,
      rebase: {
        ...state.rebase,
        rebaseCount: 1,
        offsetZ: 128,
        lastDeltaZ: -128,
      },
    };
    glows.sync(rebasedState, 0.016);
    expect(evalCalls).toBe(2 * 49);

    tracker.disposeAll();
  });

  it('ramps carry blend, fires celebratory pulse then fades out after delivery, and resets cleanly', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const glows = new DeliveryZoneGlows(gfx);

    const zonePool = createZonePoolFixture([
      { defId: 'child_solo', x: 0, z: -20, radius: 7.5, lengthM: 16, active: 1, celebratingTimer: 0 },
    ]);
    const base = createStubSimState({
      tickCount: 5,
      carriedCount: 0,
      entities: {
        ...createStubSimState().entities,
        deliveryZones: zonePool,
      },
    });

    // Empty-handed stays low carryBlend
    glows.sync(base, 0.05);
    expect(glows.currentCarryBlend).toBe(0);
    expect(glows.uZoneAlpha.value[0]).toBe(1);
    expect(glows.uZonePulse.value[0]).toBe(0);

    // Picking up a gift ramps uCarryBlend upward smoothly
    const carrying = { ...base, carriedCount: 1 };
    glows.sync(carrying, 0.1);
    expect(glows.currentCarryBlend).toBeGreaterThan(0.4);
    expect(glows.currentCarryBlend).toBeLessThan(1.0);
    for (let i = 0; i < 15; i++) {
      glows.sync(carrying, 0.1);
    }
    expect(glows.currentCarryBlend).toBe(1);

    // Delivery switches zone inactive with celebratingTimer = 2.5 -> pulse active, alpha still visible
    zonePool.active[0] = 0;
    zonePool.celebratingTimer[0] = 2.25; // 0.25s elapsed
    glows.sync(base, 0.016);
    expect(glows.uZonePulse.value[0]).toBeCloseTo(0.25 / 0.55, 2);
    expect(glows.uZoneAlpha.value[0]).toBe(1);
    expect(glows.mesh.visible).toBe(true);

    // Mid-fade (0.8s elapsed)
    zonePool.celebratingTimer[0] = 1.7;
    glows.sync(base, 0.016);
    expect(glows.uZonePulse.value[0]).toBe(0);
    expect(glows.uZoneAlpha.value[0]!).toBeGreaterThan(0.1);
    expect(glows.uZoneAlpha.value[0]!).toBeLessThan(0.9);

    // Post-fade (1.5s elapsed) -> fully hidden
    zonePool.celebratingTimer[0] = 1.0;
    glows.sync(base, 0.016);
    expect(glows.uZoneAlpha.value[0]).toBe(0);
    expect(glows.mesh.visible).toBe(false);

    // Reset clears uniform slots and geometry range
    expect(glows.uZoneAlpha.value.length).toBe(MAX_DELIVERY_ZONE_GLOWS);
    glows.reset();
    expect(glows.activeZoneCount).toBe(0);
    expect(glows.geometry.drawRange.count).toBe(0);
    expect(glows.currentCarryBlend).toBe(0);
    expect(glows.mesh.visible).toBe(false);

    tracker.disposeAll();
  });
});
