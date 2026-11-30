import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { EventBus } from '../../../core/eventBus';
import type { SimEventMap } from '../../../sim/contracts';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { ThreeRenderer } from '../renderer';
import { StumbleBurstVfx } from '../stumbleBurstVfx';

describe('StumbleBurstVfx comic ink-line stumble feedback', () => {
  it('stays hidden until triggered, frames skier facing camera, fades cleanly, and leaks 0 GPU resources', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1.5, 0.25, 500);
    camera.position.set(1.5, 6.5, -10);
    camera.lookAt(0, 1.2, -22);
    camera.updateMatrixWorld(true);

    const burst = new StumbleBurstVfx(gfx);
    scene.add(burst.rootGroup);

    expect(burst.isActive).toBe(false);
    expect(burst.mesh.visible).toBe(false);
    expect(burst.mesh.geometry.getAttribute('position')?.count).toBe(36); // 9 tapered rays x 4 vertices

    burst.trigger();
    expect(burst.isActive).toBe(true);

    burst.sync(0, 0, -22, 1.1, camera, 0.05);
    expect(burst.mesh.visible).toBe(true);
    expect(burst.mesh.material.opacity).toBeGreaterThan(0.8);
    expect(burst.rootGroup.position.y).toBeGreaterThan(1.0);
    expect(burst.rootGroup.position.z).toBeGreaterThan(-22);

    // Mid-fade opacity decreases smoothly
    for (let i = 0; i < 7; i++) {
      burst.sync(0, 0, -22, 1.1, camera, 0.05);
    }
    expect(burst.mesh.material.opacity).toBeLessThan(0.8);

    // Finishes fading out and hides completely
    for (let i = 0; i < 4; i++) {
      burst.sync(0, 0, -22, 1.1, camera, 0.05);
    }
    expect(burst.isActive).toBe(false);
    expect(burst.mesh.visible).toBe(false);
    expect(burst.mesh.material.opacity).toBe(0);

    // Immediate reset hides cleanly
    burst.trigger();
    expect(burst.isActive).toBe(true);
    burst.reset();
    expect(burst.isActive).toBe(false);
    expect(burst.mesh.visible).toBe(false);

    scene.remove(burst.rootGroup);
    burst.dispose();
    tracker.disposeAll();

    expect(tracker.checkLeaks(0, true, scene).totalLeaks).toBe(0);
    const stats = tracker.getStats();
    expect(stats.activeGeometries + stats.cachedGeometries).toBe(0);
    expect(stats.activeMaterials + stats.cachedMaterials).toBe(0);
  });

  it('activates only on stumble events inside ThreeRenderer (not full wipeouts)', () => {
    const bus = new EventBus<SimEventMap>();
    const renderer = new ThreeRenderer(null, bus, undefined, { headless: true });

    bus.emit('PLAYER_WIPEOUT', {
      hazardId: 'pine_tree',
      effect: 'wipeout',
      presentsDropped: 2,
      worldX: 0,
      worldY: 0,
      worldZ: -20,
      recoverySec: 1.2,
    });
    expect(renderer.stumbleBurstVfx.isActive).toBe(false);

    bus.emit('PLAYER_WIPEOUT', {
      hazardId: 'boulder_small',
      effect: 'stumble',
      presentsDropped: 1,
      worldX: 0,
      worldY: 0,
      worldZ: -25,
      recoverySec: 0,
    });
    expect(renderer.stumbleBurstVfx.isActive).toBe(true);

    renderer.dispose();
  });
});
