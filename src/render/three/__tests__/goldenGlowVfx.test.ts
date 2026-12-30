import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { EventBus } from '../../../core/eventBus';
import {
  createMutablePlayerIntent,
  type ReadonlySimState,
  type SimEventMap,
} from '../../../sim/contracts';
import { SkiTrackPool } from '../../../sim/entityPools';
import { SkiSimulation } from '../../../sim/skiSimulation';
import {
  drawGoldenGlow2xBadge,
  drawGoldenGlow3xBadge,
  GOLDEN_GLOW_SHOCKWAVE_DURATION_SEC,
  GoldenGlowShockwaveVfx,
} from '../goldenGlowShockwaveVfx';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { ThreeRenderer } from '../renderer';
import { SkiTracks } from '../skiTracks';
import { createSharedToonMaterials } from '../toonMaterials';

function countBracesBalanced(source: string): boolean {
  let depth = 0;
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') depth--;
    if (depth < 0) return false;
  }
  return depth === 0;
}

function pushGroundedTrackSamples(pool: SkiTrackPool, count: number, startZ = -10): void {
  for (let i = 0; i < count; i++) {
    const z = startZ - i * 1.2;
    pool.pushSample(0, z * -0.1, z, 0, 1, 0, 1, 0, 0, true);
  }
}

function createTrackSimView(
  baseState: ReadonlySimState,
  skiTracks: SkiTrackPool,
  overrides: {
    goldenGlowRemainingSec: number;
    tickCount: number;
    elapsedSec: number;
    paused?: boolean;
  },
): ReadonlySimState {
  return {
    ...baseState,
    tickCount: overrides.tickCount,
    elapsedSec: overrides.elapsedSec,
    paused: overrides.paused ?? false,
    goldenGlowRemainingSec: overrides.goldenGlowRemainingSec,
    entities: {
      ...baseState.entities,
      skiTracks,
    },
  };
}

describe('GoldenGlowShockwaveVfx & Golden SkiTracks VFX', () => {
  it('expands shockwave ring, frames skier facing camera, fades smoothly, and leaks 0 GPU resources', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1.5, 0.25, 500);
    camera.position.set(1.5, 6.5, -10);
    camera.lookAt(0, 1.2, -22);
    camera.updateMatrixWorld(true);

    const vfx = new GoldenGlowShockwaveVfx(gfx);
    scene.add(vfx.rootGroup);

    expect(vfx.isActive).toBe(false);
    expect(vfx.rootGroup.visible).toBe(false);
    expect(vfx.ringMesh.visible).toBe(false);
    expect(vfx.sunburstMesh.visible).toBe(false);
    expect(vfx.sparklesMesh.visible).toBe(false);
    expect(vfx.labelMesh.visible).toBe(false);

    for (const mesh of [vfx.ringMesh, vfx.sunburstMesh, vfx.sparklesMesh]) {
      expect(countBracesBalanced(mesh.material.vertexShader)).toBe(true);
      expect(countBracesBalanced(mesh.material.fragmentShader)).toBe(true);
      expect(mesh.castShadow).toBe(false);
      expect(mesh.frustumCulled).toBe(false);
    }
    expect(vfx.labelMesh.castShadow).toBe(false);
    expect(vfx.labelMesh.frustumCulled).toBe(false);
    expect(vfx.sunburstMesh.position.z).toBeLessThan(0);

    vfx.trigger();
    expect(vfx.isActive).toBe(true);
    expect(vfx.rootGroup.visible).toBe(true);
    expect(vfx.ringMesh.visible).toBe(true);
    expect(vfx.sunburstMesh.visible).toBe(true);
    expect(vfx.sparklesMesh.visible).toBe(true);
    expect(vfx.labelMesh.visible).toBe(true);

    // First sync frames skier facing camera and keeps bright punch-in luminance
    vfx.sync(0, 0, -22, 1.1, camera, 0.05);
    expect(vfx.rootGroup.position.y).toBeGreaterThan(1.0);
    expect(vfx.rootGroup.position.z).toBeGreaterThan(-22);
    const scale0 = vfx.ringMesh.scale.x;
    const opacity0 = (vfx.ringMesh.material.uniforms.uOpacity as { value: number }).value;
    expect(opacity0).toBeGreaterThan(0.4);
    const labelY0 = vfx.labelMesh.position.y;
    expect(labelY0).toBeGreaterThan(1.2);

    // Subsequent step expands ring monotonically and reaches full intensity
    vfx.sync(0, 0, -22, 1.1, camera, 0.08);
    const scale1 = vfx.ringMesh.scale.x;
    const opacity1 = (vfx.ringMesh.material.uniforms.uOpacity as { value: number }).value;
    expect(scale1).toBeGreaterThan(scale0);
    expect(opacity1).toBeGreaterThan(0.9);
    expect(vfx.labelMesh.position.y).toBeGreaterThan(labelY0);
    expect(vfx.labelMesh.material.opacity).toBeCloseTo(1, 5);

    // Expand further through peak (evaluates t=0.13s, advances to t=0.50s)
    vfx.sync(0, 0, -22, 1.1, camera, 0.37);
    const scale2 = vfx.ringMesh.scale.x;
    expect(scale2).toBeGreaterThan(scale1);

    // At t=0.50s (>= 0.48s sunburst, < 0.72s ring): sunburst turns off while ring and "2x" stay visible
    vfx.sync(0, 0, -22, 1.1, camera, 0.25);
    expect(vfx.isActive).toBe(true);
    expect(vfx.sunburstMesh.visible).toBe(false);
    expect(vfx.ringMesh.visible).toBe(true);
    expect(vfx.labelMesh.visible).toBe(true);
    const lateOpacity = (vfx.ringMesh.material.uniforms.uOpacity as { value: number }).value;
    expect(lateOpacity).toBeLessThan(opacity1);

    // At t=0.75s (> 0.72s ring, < 0.90s total): ring finishes while "2x" stays visible and fades out
    vfx.sync(0, 0, -22, 1.1, camera, 0.05);
    expect(vfx.isActive).toBe(true);
    expect(vfx.ringMesh.visible).toBe(false);
    expect(vfx.labelMesh.visible).toBe(true);
    expect(vfx.labelMesh.material.opacity).toBeLessThan(1);
    expect(vfx.labelMesh.material.opacity).toBeGreaterThan(0);

    // Advance beyond total duration: hides cleanly
    vfx.sync(0, 0, -22, 1.1, camera, GOLDEN_GLOW_SHOCKWAVE_DURATION_SEC);
    expect(vfx.isActive).toBe(false);
    expect(vfx.rootGroup.visible).toBe(false);
    expect(vfx.ringMesh.visible).toBe(false);
    expect(vfx.labelMesh.visible).toBe(false);
    expect(vfx.labelMesh.material.opacity).toBe(0);
    expect((vfx.ringMesh.material.uniforms.uOpacity as { value: number }).value).toBe(0);

    // Immediate reset hides cleanly
    vfx.trigger();
    expect(vfx.isActive).toBe(true);
    vfx.reset();
    expect(vfx.isActive).toBe(false);
    expect(vfx.rootGroup.visible).toBe(false);
    expect(vfx.labelMesh.visible).toBe(false);

    scene.remove(vfx.rootGroup);
    vfx.dispose();
    tracker.disposeAll();

    expect(tracker.checkLeaks(0, true, scene).totalLeaks).toBe(0);
    const stats = tracker.getStats();
    expect(stats.activeGeometries + stats.cachedGeometries).toBe(0);
    expect(stats.activeMaterials + stats.cachedMaterials).toBe(0);
    expect(stats.activeTextures + stats.cachedTextures).toBe(0);
    expect(stats.activeObjects + stats.cachedObjects).toBe(0);
  });

  it('draws the crisp storybook "2x" callout onto Canvas2D with balanced save/restore and finite coords', () => {
    const noopGrad = { addColorStop: () => undefined };
    let saveDepth = 0;
    const strokeCalls: Array<[string, number, number]> = [];
    const fillCalls: Array<[string, number, number]> = [];

    const checkFinite = (args: unknown[]): void => {
      for (const arg of args) {
        if (typeof arg === 'number') {
          expect(Number.isFinite(arg)).toBe(true);
        }
      }
    };

    const target: Record<string, unknown> = {
      fillStyle: '#000000',
      strokeStyle: '#000000',
      shadowColor: 'transparent',
      shadowBlur: 0,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      lineJoin: 'miter',
      lineCap: 'butt',
      lineWidth: 1,
      save: () => {
        saveDepth++;
      },
      restore: () => {
        saveDepth--;
        expect(saveDepth).toBeGreaterThanOrEqual(0);
      },
      createRadialGradient: (...args: unknown[]) => {
        checkFinite(args);
        return noopGrad;
      },
      createLinearGradient: (...args: unknown[]) => {
        checkFinite(args);
        return noopGrad;
      },
      strokeText: (text: string, x: number, y: number) => {
        checkFinite([x, y]);
        strokeCalls.push([text, x, y]);
      },
      fillText: (text: string, x: number, y: number) => {
        checkFinite([x, y]);
        fillCalls.push([text, x, y]);
      },
    };
    const ctx = new Proxy(target, {
      get(obj, prop) {
        if (prop in obj) return obj[prop as string];
        return (...args: unknown[]) => {
          checkFinite(args);
          return undefined;
        };
      },
    }) as unknown as CanvasRenderingContext2D;

    drawGoldenGlow2xBadge(ctx);
    expect(saveDepth).toBe(0);
    expect(strokeCalls).toHaveLength(2);
    expect(fillCalls).toHaveLength(1);
    expect(strokeCalls.every((c) => c[0] === '2x')).toBe(true);
    expect(fillCalls[0]?.[0]).toBe('2x');

    strokeCalls.length = 0;
    fillCalls.length = 0;
    drawGoldenGlow3xBadge(ctx);
    expect(saveDepth).toBe(0);
    expect(strokeCalls).toHaveLength(2);
    expect(fillCalls).toHaveLength(1);
    expect(strokeCalls.every((c) => c[0] === '3x')).toBe(true);
    expect(fillCalls[0]?.[0]).toBe('3x');
  });

  it('switches shockwave label cleanly between 2x and 3x callouts with zero GPU leaks', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1.5, 0.25, 500);
    const vfx = new GoldenGlowShockwaveVfx(gfx);
    scene.add(vfx.rootGroup);

    vfx.trigger(3);
    expect(vfx.label3xMesh.visible).toBe(true);
    expect(vfx.labelMesh.visible).toBe(false);
    vfx.sync(0, 0, -20, 1.0, camera, 0.08);
    expect(vfx.label3xMesh.visible).toBe(true);
    expect(vfx.labelMesh.visible).toBe(false);

    // Immediate downgrade from 3x -> 2x switches callout on screen right away
    vfx.trigger(2);
    expect(vfx.labelMesh.visible).toBe(true);
    expect(vfx.label3xMesh.visible).toBe(false);
    vfx.sync(0, 0, -20, 1.0, camera, 0.08);
    expect(vfx.labelMesh.visible).toBe(true);
    expect(vfx.label3xMesh.visible).toBe(false);

    scene.remove(vfx.rootGroup);
    vfx.dispose();
    tracker.disposeAll();
    expect(tracker.checkLeaks(0, true, scene).totalLeaks).toBe(0);
    const stats = tracker.getStats();
    expect(stats.activeTextures + stats.cachedTextures).toBe(0);
    expect(stats.activeMaterials + stats.cachedMaterials).toBe(0);
    expect(stats.activeGeometries + stats.cachedGeometries).toBe(0);
  });

  it('activates shockwave on GOLDEN_GLOW_ACTIVATED inside ThreeRenderer, resets cleanly, and leaks 0 GPU resources', () => {
    const sim = new SkiSimulation({ seed: 42, startStageId: 'sunny-blue' });
    const eventBus = new EventBus<SimEventMap>();
    const renderer = new ThreeRenderer(null, eventBus, undefined, { headless: true });

    const s0 = sim.getState();
    renderer.sync(s0, 1.0, 1 / 60, 50);
    expect(renderer.goldenGlowShockwaveVfx.isActive).toBe(false);

    eventBus.emit('GOLDEN_GLOW_ACTIVATED', {
      source: 'slalom_gate',
      durationSec: 6,
      worldX: 0,
      worldY: 0,
      worldZ: -20,
    });
    expect(renderer.goldenGlowShockwaveVfx.isActive).toBe(true);

    sim.step(1 / 60, createMutablePlayerIntent());
    renderer.sync(sim.getState(), 1.0, 1 / 60, 50);
    expect(renderer.goldenGlowShockwaveVfx.rootGroup.visible).toBe(true);

    // Rewinding tickCount resets active shockwave cleanly
    const rewound: ReadonlySimState = {
      ...sim.getState(),
      tickCount: 0,
      elapsedSec: 0,
      goldenGlowRemainingSec: 0,
    };
    renderer.sync(rewound, 1.0, 1 / 60, 50);
    expect(renderer.goldenGlowShockwaveVfx.isActive).toBe(false);
    expect(renderer.goldenGlowShockwaveVfx.rootGroup.visible).toBe(false);

    expect(renderer.runLeakCheck(0, true).totalLeaks).toBe(0);
    renderer.dispose();
    const afterStats = renderer.getGraphicsTracker().getStats();
    expect(afterStats.activeGeometries + afterStats.cachedGeometries).toBe(0);
    expect(afterStats.activeMaterials + afterStats.cachedMaterials).toBe(0);
    expect(afterStats.activeTextures + afterStats.cachedTextures).toBe(0);
    expect(afterStats.activeObjects + afterStats.cachedObjects).toBe(0);
    sim.dispose();
  });

  it('renders SkiTracks gold during Golden Glow and fades smoothly back to snow instead of snapping off', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    const sim = new SkiSimulation({ seed: 101, startStageId: 'sunny-blue' });
    const baseState = sim.getState();

    const pool = new SkiTrackPool(64);
    const tracks = new SkiTracks(gfx, 64, undefined, shared.sharedUniforms);
    const aTrackData = tracks.mesh.geometry.getAttribute('aTrackData') as THREE.BufferAttribute;
    expect(aTrackData.itemSize).toBe(3);

    // 1. Inactive glow: all samples have gold == 0
    pushGroundedTrackSamples(pool, 4, -5);
    tracks.sync(
      createTrackSimView(baseState, pool, {
        goldenGlowRemainingSec: 0,
        tickCount: 1,
        elapsedSec: 0.05,
      }),
      0.05,
    );
    expect(tracks.liveGoldIntensity).toBe(0);
    for (let s = 0; s < 4; s++) {
      expect(aTrackData.getZ(s * 4)).toBe(0);
    }

    // 2. Enter Golden Glow and push new samples: newly carved tracks ramp smoothly to full gold
    let tick = 2;
    let elapsed = 0.05;
    for (let step = 0; step < 6; step++) {
      tick += 1;
      elapsed += 0.05;
      pool.pushSample(0, -1 - step * 0.2, -10 - step * 1.2, 0, 1, 0, 1, 0, 0, true);
      tracks.sync(
        createTrackSimView(baseState, pool, {
          goldenGlowRemainingSec: 5.8 - step * 0.05,
          tickCount: tick,
          elapsedSec: elapsed,
        }),
        0.05,
      );
    }
    expect(tracks.liveGoldIntensity).toBeCloseTo(1, 5);
    // Older initial snow sample (index 0) remains snow (gold === 0), latest golden sample > 0.9
    expect(aTrackData.getZ(0)).toBe(0);
    const newestIdx = (pool.count - 1) * 4;
    expect(aTrackData.getZ(newestIdx)).toBeGreaterThan(0.95);

    // 3. Golden Glow ends: neither liveGoldIntensity nor existing gold track slot snaps to 0!
    tick += 1;
    elapsed += 0.05;
    pool.pushSample(0, -2.2, -17.2, 0, 1, 0, 1, 0, 0, true);
    tracks.sync(
      createTrackSimView(baseState, pool, {
        goldenGlowRemainingSec: 0,
        tickCount: tick,
        elapsedSec: elapsed,
      }),
      0.05,
    );
    const afterEndLiveGold = tracks.liveGoldIntensity;
    expect(afterEndLiveGold).toBeGreaterThan(0.85);
    expect(afterEndLiveGold).toBeLessThan(1.0);
    const newlyCarvedPostGlowIdx = (pool.count - 1) * 4;
    const postGlowSlotZ = aTrackData.getZ(newlyCarvedPostGlowIdx);
    expect(postGlowSlotZ).toBeGreaterThan(0.8);
    expect(postGlowSlotZ).toBeLessThan(1.0);

    // 4. Pause freezes decay cleanly
    const frozenLiveGold = tracks.liveGoldIntensity;
    tracks.sync(
      createTrackSimView(baseState, pool, {
        goldenGlowRemainingSec: 0,
        tickCount: tick,
        elapsedSec: elapsed,
        paused: true,
      }),
      0,
    );
    expect(tracks.liveGoldIntensity).toBe(frozenLiveGold);

    // 5. Gradually fade both liveGoldIntensity and previously stamped golden tracks over ~2.6s
    let prevTrailGold = postGlowSlotZ;
    for (let f = 0; f < 55; f++) {
      tick += 1;
      elapsed += 0.05;
      pool.stepAges(0.05, 6.0);
      pool.pushSample(0, -2.5 - f * 0.1, -19 - f * 1.1, 0, 1, 0, 1, 0, 0, true);
      tracks.sync(
        createTrackSimView(baseState, pool, {
          goldenGlowRemainingSec: 0,
          tickCount: tick,
          elapsedSec: elapsed,
        }),
        0.05,
      );
      if (f === 5) {
        const midTrailGold = aTrackData.getZ((pool.count - 1) * 4);
        expect(midTrailGold).toBeLessThan(prevTrailGold);
        prevTrailGold = midTrailGold;
      }
    }
    expect(tracks.liveGoldIntensity).toBe(0);
    for (let s = 0; s < pool.count; s++) {
      expect(aTrackData.getZ(s * 4)).toBe(0);
    }

    tracks.reset();
    expect(tracks.liveGoldIntensity).toBe(0);
    expect(tracks.mesh.geometry.drawRange.count).toBe(0);

    sim.dispose();
    tracker.disposeAll();
    const stats = tracker.getStats();
    expect(stats.activeGeometries + stats.cachedGeometries).toBe(0);
    expect(stats.activeMaterials + stats.cachedMaterials).toBe(0);
  });
});
