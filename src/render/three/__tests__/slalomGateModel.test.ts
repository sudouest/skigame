import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { EventBus } from '../../../core/eventBus';
import { createMutablePlayerIntent, type SimEventMap } from '../../../sim/contracts';
import { SkiSimulation } from '../../../sim/skiSimulation';
import {
  buildCopingMarkerPoleGeometry,
  buildSlalomPennantGeometry,
  buildSlalomPoleGeometry,
  computeSlalomWindStrength,
  COPING_MARKER_BASE_Y,
  COPING_MARKER_PENNANT_LENGTH_M,
  createCopingMarkerModelAsset,
  createCopingMarkerObject,
  createSlalomGateAssets,
  createTripleSlalomGateAssets,
  drawCopingMarkerAtlas,
  drawSlalomGateAtlas,
  drawTripleSlalomGateAtlas,
  evalSlalomPennantBounds,
  evaluateSlalomFlagOffset,
  evaluateSlalomPoleBend,
  SLALOM_GATE_ATLAS_SIZE,
  SLALOM_GATE_ATLAS_TILES,
  SLALOM_POLE_BASE_Y,
  SLALOM_POLE_HINGE_Y,
  SLALOM_POLE_MAX_BEND_RAD,
  SLALOM_POLE_OUTWARD_LEAN_RAD,
  SLALOM_POLE_TOP_Y,
  type SlalomGateTileName,
} from '../models/slalomGateModel';
import { createSmoothOutlineMaterial, syncOutlineMaterialForAspect } from '../outlineShader';
import { createSharedToonMaterials } from '../toonMaterials';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { ThreeRenderer } from '../renderer';

function createRecordingCanvas2DContext(): CanvasRenderingContext2D {
  const noopGradient = { addColorStop: () => undefined };
  const target: Record<string, unknown> = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineJoin: 'round',
    lineCap: 'round',
    createLinearGradient: () => noopGradient,
    createRadialGradient: () => noopGradient,
  };
  return new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return obj[prop as string];
      return (...args: unknown[]) => {
        for (const arg of args) {
          if (typeof arg === 'number') {
            expect(Number.isFinite(arg)).toBe(true);
          }
        }
        return undefined;
      };
    },
  }) as unknown as CanvasRenderingContext2D;
}

function computeSignedVolume(geometry: THREE.BufferGeometry): number {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const cross = new THREE.Vector3();
  let volume6 = 0;

  for (let i = 0; i < pos.count; i += 3) {
    v0.fromBufferAttribute(pos, i);
    v1.fromBufferAttribute(pos, i + 1);
    v2.fromBufferAttribute(pos, i + 2);
    cross.crossVectors(v1, v2);
    volume6 += v0.dot(cross);
  }
  return volume6 / 6;
}

describe('Storybook Slalom Gate Poles & Instanced Pool Rendering', () => {
  it('defines 6 non-overlapping 1024x1024 atlas tiles and paints finite sun-banner artwork', () => {
    const keys = Object.keys(SLALOM_GATE_ATLAS_TILES) as SlalomGateTileName[];
    expect(keys).toHaveLength(6);
    expect(SLALOM_GATE_ATLAS_SIZE).toBe(1024);

    for (let i = 0; i < keys.length; i++) {
      const a = SLALOM_GATE_ATLAS_TILES[keys[i]!];
      expect(a.px + a.pw).toBeLessThanOrEqual(SLALOM_GATE_ATLAS_SIZE);
      expect(a.py + a.ph).toBeLessThanOrEqual(SLALOM_GATE_ATLAS_SIZE);
      for (let j = i + 1; j < keys.length; j++) {
        const b = SLALOM_GATE_ATLAS_TILES[keys[j]!];
        const overlapX = a.px < b.px + b.pw && a.px + a.pw > b.px;
        const overlapY = a.py < b.py + b.ph && a.py + a.ph > b.py;
        expect(overlapX && overlapY).toBe(false);
      }
    }
    expect(() => drawSlalomGateAtlas(createRecordingCanvas2DContext())).not.toThrow();
  });

  it('evaluates wavy pennant bounds strictly inside (0, 1) with broad root and sharp tip', () => {
    for (let i = 0; i <= 20; i++) {
      const u = i / 20;
      const { topTy, botTy } = evalSlalomPennantBounds(u);
      expect(botTy).toBeGreaterThan(0);
      expect(topTy).toBeLessThan(1);
      expect(topTy).toBeGreaterThan(botTy);
    }

    const rootBounds = evalSlalomPennantBounds(0);
    const tipBounds = evalSlalomPennantBounds(1);
    expect(rootBounds.topTy - rootBounds.botTy).toBeGreaterThan(0.8);
    expect(tipBounds.topTy - tipBounds.botTy).toBeLessThan(0.06);
  });

  it('builds watertight pennant & pole geometry with pinned rigid aFlagWave weights', () => {
    const pennant = buildSlalomPennantGeometry();
    const pole = buildSlalomPoleGeometry('TestSlalomPole');
    expect((pole.getAttribute('position') as THREE.BufferAttribute).count / 3).toBeLessThanOrEqual(
      680,
    );

    for (const g of [pennant, pole]) {
      const pos = g.getAttribute('position') as THREE.BufferAttribute;
      const norm = g.getAttribute('normal') as THREE.BufferAttribute;
      const uv = g.getAttribute('uv') as THREE.BufferAttribute;
      const flagWave = g.getAttribute('aFlagWave') as THREE.BufferAttribute;
      expect(pos.count).toBeGreaterThan(0);
      expect(flagWave).toBeDefined();
      expect(flagWave.itemSize).toBe(2);
      expect(flagWave.count).toBe(pos.count);

      for (let i = 0; i < pos.count; i++) {
        expect(Number.isFinite(pos.getX(i))).toBe(true);
        expect(Number.isFinite(pos.getY(i))).toBe(true);
        expect(Number.isFinite(pos.getZ(i))).toBe(true);
        expect(Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i))).toBeCloseTo(1, 3);
        expect(uv.getX(i)).toBeGreaterThanOrEqual(0);
        expect(uv.getX(i)).toBeLessThanOrEqual(1);
        expect(uv.getY(i)).toBeGreaterThanOrEqual(0);
        expect(uv.getY(i)).toBeLessThanOrEqual(1);
        expect(flagWave.getX(i)).toBeGreaterThanOrEqual(0);
        expect(flagWave.getX(i)).toBeLessThanOrEqual(1);
        expect(flagWave.getY(i)).toBeGreaterThan(0);
        expect(flagWave.getY(i)).toBeLessThan(1);
      }
    }

    const pennantWave = pennant.getAttribute('aFlagWave') as THREE.BufferAttribute;
    let minPennantU = Infinity;
    let maxPennantU = -Infinity;
    for (let i = 0; i < pennantWave.count; i++) {
      const u = pennantWave.getX(i);
      if (u < minPennantU) minPennantU = u;
      if (u > maxPennantU) maxPennantU = u;
    }
    expect(minPennantU).toBeCloseTo(0, 5);
    expect(maxPennantU).toBeCloseTo(1, 5);
    expect(computeSignedVolume(pennant)).toBeGreaterThan(0);

    // Every rigid pole, base snowdrift, collar, and finial vertex must stay strictly pinned (aFlagWave.x === 0)
    const polePos = pole.getAttribute('position') as THREE.BufferAttribute;
    const poleWave = pole.getAttribute('aFlagWave') as THREE.BufferAttribute;
    let rigidChecked = 0;
    let bannerVerts = 0;
    for (let i = 0; i < polePos.count; i++) {
      const y = polePos.getY(i);
      const u = poleWave.getX(i);
      if (y < 1.5 || y > 2.95) {
        expect(u).toBe(0);
        rigidChecked++;
      } else if (u > 0.05) {
        bannerVerts++;
      }
    }
    expect(rigidChecked).toBeGreaterThan(0);
    expect(bannerVerts).toBeGreaterThan(0);

    pole.computeBoundingBox();
    expect(pole.boundingBox!.min.y).toBeCloseTo(SLALOM_POLE_BASE_Y, 2);
    expect(pole.boundingBox!.max.y).toBeGreaterThan(SLALOM_POLE_TOP_Y + 0.3);
    expect(pole.boundingBox!.max.x).toBeGreaterThan(1.4);
    expect(pole.boundingBox!.min.x).toBeLessThan(-0.35);
    expect(pole.getAttribute('aSmoothNormal')).toBeDefined();

    const poleFlex = pole.getAttribute('aPoleFlex') as THREE.BufferAttribute;
    expect(poleFlex).toBeDefined();
    expect(poleFlex.itemSize).toBe(1);
    expect(poleFlex.count).toBe(polePos.count);
    let rigidFlexCount = 0;
    let upperFlexCount = 0;
    for (let i = 0; i < polePos.count; i++) {
      const f = poleFlex.getX(i);
      expect(f === 0 || f === 1).toBe(true);
      if (f === 0) {
        expect(polePos.getY(i)).toBeLessThan(0.35);
        rigidFlexCount++;
      } else {
        upperFlexCount++;
      }
    }
    expect(rigidFlexCount).toBeGreaterThan(0);
    expect(upperFlexCount).toBeGreaterThan(0);

    // Pure pole bend keeps grounded vertices fixed and rotates upper vertices around SLALOM_POLE_HINGE_Y
    expect(evaluateSlalomPoleBend(0.1, -0.5, 0.2, 0, 0.9, -0.3)).toEqual({ x: 0.1, y: -0.5, z: 0.2 });
    const bentHorizontal = evaluateSlalomPoleBend(0, SLALOM_POLE_HINGE_Y + 2.0, 0, 1, 0, -Math.PI * 0.5);
    expect(bentHorizontal.y).toBeCloseTo(SLALOM_POLE_HINGE_Y, 3);
    expect(bentHorizontal.z).toBeCloseTo(-2.0, 3);
    expect(Math.abs(bentHorizontal.x)).toBeLessThan(1e-4);
    const bentClamped = evaluateSlalomPoleBend(0, SLALOM_POLE_HINGE_Y + 2.0, 0, 1, 0, -2.5);
    expect(bentClamped.y).toBeCloseTo(SLALOM_POLE_HINGE_Y + 2.0 * Math.cos(SLALOM_POLE_MAX_BEND_RAD), 3);
    expect(bentClamped.z).toBeCloseTo(-2.0 * Math.sin(SLALOM_POLE_MAX_BEND_RAD), 3);
    expect(Math.abs(bentClamped.x)).toBeLessThan(1e-4);

    pennant.dispose();
    pole.dispose();
  });

  it('evaluates gentle weather-scaled flag flutter pinned cleanly at the pole root', () => {
    expect(computeSlalomWindStrength(Number.NaN)).toBe(0);
    expect(computeSlalomWindStrength(1.5)).toBe(0);
    expect(computeSlalomWindStrength(4.5)).toBeCloseTo(3 / 11, 5);
    expect(computeSlalomWindStrength(12.5)).toBe(1);
    expect(computeSlalomWindStrength(-12.5)).toBe(1);

    // Pole & buried root (u <= 0.05) remain completely stationary across any phase or storm speed
    for (const u of [0, 0.02, 0.05]) {
      for (const windPhase of [0, 1.3, 4.7]) {
        const off = evaluateSlalomFlagOffset(u, 0.5, 0.9, windPhase, 1.0);
        expect(off).toEqual({ dx: 0, dy: 0, dz: 0, dZdx: 0 });
      }
    }

    // Mid-flag and tip oscillate smoothly, boundedly, and scale up with storm wind
    let maxCalmDz = 0;
    let maxCalmDy = 0;
    let maxStormDz = 0;
    let maxStormDy = 0;
    let minStormDx = 0;
    for (let s = 0; s < 32; s++) {
      const wp = (s / 32) * Math.PI * 2;
      const midCalm = evaluateSlalomFlagOffset(0.55, 0.6, 0.4, wp, 0);
      const tipCalm = evaluateSlalomFlagOffset(1.0, 0.47, 0.4, wp, 0);
      const tipStorm = evaluateSlalomFlagOffset(1.0, 0.47, 0.4, wp, 1);

      expect(Number.isFinite(midCalm.dz)).toBe(true);
      expect(Number.isFinite(tipStorm.dZdx)).toBe(true);
      maxCalmDz = Math.max(maxCalmDz, Math.abs(tipCalm.dz));
      maxCalmDy = Math.max(maxCalmDy, Math.abs(tipCalm.dy));
      maxStormDz = Math.max(maxStormDz, Math.abs(tipStorm.dz));
      maxStormDy = Math.max(maxStormDy, Math.abs(tipStorm.dy));
      minStormDx = Math.min(minStormDx, tipStorm.dx);
    }
    expect(maxCalmDz).toBeGreaterThan(0.18);
    expect(maxCalmDz).toBeLessThan(0.28);
    expect(maxCalmDy).toBeGreaterThan(0.14);
    expect(maxCalmDy).toBeLessThan(0.24);
    expect(maxStormDz).toBeGreaterThan(maxCalmDz * 1.4);
    expect(maxStormDz).toBeLessThan(0.45);
    expect(maxStormDy).toBeGreaterThan(0.22);
    expect(maxStormDy).toBeLessThan(0.35);
    expect(minStormDx).toBeLessThan(-0.08);
    expect(minStormDx).toBeGreaterThan(-0.18);

    // Per-flag speedScale causes diverging waves over time while wrapping seamlessly at Math.PI * 400
    let maxSpeedDiff = 0;
    for (let s = 1; s <= 12; s++) {
      const wp = (s / 12) * Math.PI * 2;
      const slow = evaluateSlalomFlagOffset(0.85, 0.52, 0.4, wp, 0.3, 0.8);
      const fast = evaluateSlalomFlagOffset(0.85, 0.52, 0.4, wp, 0.3, 1.2);
      maxSpeedDiff = Math.max(maxSpeedDiff, Math.hypot(fast.dz - slow.dz, fast.dy - slow.dy));
    }
    expect(maxSpeedDiff).toBeGreaterThan(0.1);

    for (let k = 0; k <= 10; k++) {
      const speed = 0.8 + k * 0.04;
      const atZero = evaluateSlalomFlagOffset(0.9, 0.6, 1.23, 0, 0.5, speed);
      const atWrap = evaluateSlalomFlagOffset(0.9, 0.6, 1.23, Math.PI * 400, 0.5, speed);
      expect(atWrap.dx).toBeCloseTo(atZero.dx, 5);
      expect(atWrap.dy).toBeCloseTo(atZero.dy, 5);
      expect(atWrap.dz).toBeCloseTo(atZero.dz, 5);
    }
  });

  it('injects synchronized wind flutter shaders into toon, outline, and shadow-depth materials', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    const baseOutline = createSmoothOutlineMaterial(gfx);
    const assets = createSlalomGateAssets(gfx, shared, baseOutline);

    const toonLib = THREE.ShaderLib.toon!;
    const toonShader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: toonLib.vertexShader,
      fragmentShader: toonLib.fragmentShader,
    };
    assets.toonMaterial.onBeforeCompile(
      toonShader as unknown as THREE.WebGLProgramParametersWithUniforms,
      {} as THREE.WebGLRenderer,
    );
    expect(toonShader.vertexShader).toContain('computeSlalomFlagOffset');
    expect(toonShader.vertexShader).toContain('attribute vec2 aFlagWave');
    expect(toonShader.vertexShader).toContain('attribute vec2 aFlagPhase');
    expect(toonShader.vertexShader).toContain('transformed += slalomFlagDisp;');
    expect(toonShader.vertexShader).toContain('attribute float aPoleFlex;');
    expect(toonShader.vertexShader).toContain('attribute vec2 aPoleBend;');
    expect(toonShader.vertexShader).toContain('applySlalomPoleBendPosOnly(transformed, aPoleFlex, slalomPoleBend);');
    expect(toonShader.vertexShader).toContain('vFlagFoldShade');
    expect(toonShader.fragmentShader).toContain('uniform vec3 uBiomeTint;');
    expect(toonShader.fragmentShader).toContain('vFlagFoldShade');
    expect(toonShader.uniforms.uFlagWindPhase).toBe(assets.uFlagWindPhase);
    expect(toonShader.uniforms.uFlagWindStrength).toBe(assets.uFlagWindStrength);

    const depthLib = THREE.ShaderLib.depth!;
    const depthShader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: depthLib.vertexShader,
      fragmentShader: depthLib.fragmentShader,
    };
    assets.depthMaterial.onBeforeCompile(
      depthShader as unknown as THREE.WebGLProgramParametersWithUniforms,
      {} as THREE.WebGLRenderer,
    );
    expect(depthShader.vertexShader).toContain('computeSlalomFlagOffset');
    expect(depthShader.vertexShader).toContain('transformed += computeSlalomFlagOffset(');
    expect(depthShader.vertexShader).toContain('applySlalomPoleBendPosOnly(transformed, aPoleFlex, slalomPoleBend);');
    expect(depthShader.uniforms.uFlagWindPhase).toBe(assets.uFlagWindPhase);
    expect(depthShader.uniforms.uFlagWindStrength).toBe(assets.uFlagWindStrength);

    expect(assets.outlineMaterial.vertexShader).toContain('computeSlalomFlagOffset');
    expect(assets.outlineMaterial.vertexShader).toContain('vec4(position + slalomFlagDisp, 1.0)');
    expect(assets.outlineMaterial.vertexShader).toContain('applySlalomPoleBend(localPos.xyz, smoothDir, aPoleFlex, slalomPoleBend);');
    expect(assets.outlineMaterial.uniforms.uFlagWindPhase).toBe(assets.uFlagWindPhase);
    expect(assets.outlineMaterial.uniforms.uFlagWindStrength).toBe(assets.uFlagWindStrength);

    // Outline width updates via baseOutline must reflect live on SlalomGateOutlineMaterial
    expect(assets.outlineMaterial.uniforms.uOutlineWidth).toBe(baseOutline.uniforms.uOutlineWidth);
    syncOutlineMaterialForAspect(baseOutline, 9 / 16);
    expect(assets.outlineMaterial.uniforms.uOutlineWidth!.value).toBe(
      baseOutline.uniforms.uOutlineWidth!.value,
    );

    tracker.markAllForContextRestore();
    tracker.disposeAll();
  });

  it('mounts SlalomPolePool and CopingMarkerPool with split routing, flutter phase clock, depth materials, and 0 GPU leaks', () => {
    const sim = new SkiSimulation({ seed: 101, startStageId: 'sunny-blue' });
    const eventBus = new EventBus<SimEventMap>();
    const renderer = new ThreeRenderer(null, eventBus, undefined, { headless: true });

    const gates0 = sim.getState().entities.slalomGates;
    expect(gates0.count).toBeGreaterThan(0);
    let scoring2xCount = 0;
    let scoring3xCount = 0;
    let copingMarkerGateCount = 0;
    for (let i = 0; i < gates0.count; i++) {
      if (gates0.markerStyle[i] === 1) copingMarkerGateCount++;
      else if ((gates0.pointMultiplier[i] ?? 2) >= 2.5) scoring3xCount++;
      else scoring2xCount++;
    }
    expect(scoring2xCount + scoring3xCount).toBeGreaterThan(0);
    expect(copingMarkerGateCount).toBe(0);

    // Start screen (paused === true, tickCount === 0): flags still flutter gently
    renderer.sync(sim.getState(), 1.0, 1 / 60, 50);

    const pool = renderer.scene.getObjectByName('SlalomPolePool') as THREE.InstancedMesh;
    const outlinePool = renderer.scene.getObjectByName('SlalomPolePool_Outline') as THREE.InstancedMesh;
    const pool3x = renderer.scene.getObjectByName('SlalomPole3xPool') as THREE.InstancedMesh;
    const outlinePool3x = renderer.scene.getObjectByName('SlalomPole3xPool_Outline') as THREE.InstancedMesh;
    const copingPool = renderer.scene.getObjectByName('CopingMarkerPool') as THREE.InstancedMesh;
    const copingOutlinePool = renderer.scene.getObjectByName('CopingMarkerPool_Outline') as THREE.InstancedMesh;
    expect(pool).toBeDefined();
    expect(outlinePool).toBeDefined();
    expect(pool3x).toBeDefined();
    expect(outlinePool3x).toBeDefined();
    expect(copingPool).toBeDefined();
    expect(copingOutlinePool).toBeDefined();
    expect(pool.frustumCulled).toBe(false);
    expect(outlinePool.frustumCulled).toBe(false);
    expect(copingPool.frustumCulled).toBe(false);
    expect(copingOutlinePool.frustumCulled).toBe(false);
    expect(pool.castShadow).toBe(true);
    expect(outlinePool.castShadow).toBe(false);
    expect(copingPool.castShadow).toBe(true);
    expect(copingOutlinePool.castShadow).toBe(false);
    expect(pool.count).toBe(scoring2xCount * 2);
    expect(outlinePool.count).toBe(pool.count);
    expect(pool3x.count).toBe(scoring3xCount * 2);
    expect(outlinePool3x.count).toBe(pool3x.count);
    expect(copingPool.count).toBe(0);
    expect(copingOutlinePool.count).toBe(0);

    expect(pool.customDepthMaterial).toBeDefined();
    expect(pool.customDepthMaterial!.name).toBe('SlalomGateDepthMaterial');
    const outlineMat = outlinePool.material as THREE.ShaderMaterial;
    expect(outlineMat.name).toBe('SlalomGateOutlineMaterial');
    expect(copingPool.customDepthMaterial).toBeDefined();
    expect(copingPool.customDepthMaterial!.name).toBe('CopingMarkerDepthMaterial');
    const copingOutlineMat = copingOutlinePool.material as THREE.ShaderMaterial;
    expect(copingOutlineMat.name).toBe('CopingMarkerOutlineMaterial');
    expect(copingPool.material).not.toBe(pool.material);

    const phaseAttr = pool.geometry.getAttribute('aFlagPhase') as THREE.InstancedBufferAttribute;
    expect(phaseAttr).toBeDefined();
    expect(phaseAttr.itemSize).toBe(2);
    const bendAttr = pool.geometry.getAttribute('aPoleBend') as THREE.InstancedBufferAttribute;
    expect(bendAttr).toBeDefined();
    expect(bendAttr.itemSize).toBe(2);
    expect(pool.geometry.getAttribute('aPoleFlex')).toBeDefined();

    const p0 = phaseAttr.getX(0);
    const p1 = phaseAttr.getX(1);
    const wrappedDiff = Math.min(
      Math.abs(p0 - p1),
      Math.PI * 2 - Math.abs(p0 - p1),
    );
    expect(wrappedDiff).toBeGreaterThanOrEqual(2.0);

    const s0 = phaseAttr.getY(0);
    const s1 = phaseAttr.getY(1);
    expect(s0).toBeGreaterThanOrEqual(0.8);
    expect(s0).toBeLessThanOrEqual(1.2001);
    expect(s1).toBeGreaterThanOrEqual(0.8);
    expect(s1).toBeLessThanOrEqual(1.2001);
    expect(Math.abs(s0 - s1)).toBeGreaterThanOrEqual(0.075);

    const uPhase = outlineMat.uniforms.uFlagWindPhase as { value: number };
    const startPhase0 = uPhase.value;
    expect(startPhase0).toBeGreaterThan(0);

    renderer.sync(sim.getState(), 1.0, 1 / 60, 50);
    const startPhase1 = uPhase.value;
    expect(startPhase1 - startPhase0).toBeGreaterThanOrEqual((10.8 / 60) * 0.95);

    // Active play advances wind phase
    const intent = createMutablePlayerIntent();
    sim.setPaused(false);
    sim.step(1 / 60, intent);
    renderer.sync(sim.getState(), 1.0, 1 / 60, 50);
    const playPhase = uPhase.value;
    expect(playPhase).toBeGreaterThan(startPhase1);

    // Pausing mid-run (tickCount > 0) freezes wind phase cleanly on both pools
    sim.setPaused(true);
    renderer.sync(sim.getState(), 1.0, 1 / 60, 50);
    expect(uPhase.value).toBe(playPhase);
    expect((copingOutlineMat.uniforms.uFlagWindPhase as { value: number }).value).toBe(playPhase);

    // Reset into a treeHalfpipe SideSpur and confirm default gameplay spawns zero markerStyle === 1
    // coping markers (copingPool.count === 0), then inject a synthetic markerStyle === 1 gate to
    // verify CopingMarkerPool split routing and synchronized wind-phase freezing.
    sim.reset(3141, 'skier_fox', {
      gameMode: 'endless',
      startStageId: 'sunny-blue',
      forkMode: 'lock',
      progressiveDifficulty: false,
      terrainExperiment: { kind: 'sideSpur', spurTheme: 'treeHalfpipe', sideSign: 1 },
    });
    renderer.sync(sim.getState(), 1.0, 1 / 60, 50);
    const pipeGates = sim.getState().entities.slalomGates;
    let pipeScoring = 0;
    let pipeCoping = 0;
    for (let i = 0; i < pipeGates.count; i++) {
      if (pipeGates.markerStyle[i] === 1) pipeCoping++;
      else pipeScoring++;
    }
    expect(pipeCoping).toBe(0);
    expect(pipeScoring).toBeGreaterThan(0);
    expect(pool.count).toBe(pipeScoring * 2);
    expect(outlinePool.count).toBe(pipeScoring * 2);
    expect(copingPool.count).toBe(0);
    expect(copingOutlinePool.count).toBe(0);

    // Inject a synthetic markerStyle === 1 gate into sim's slalomGates pool and verify split routing
    const slalomPool = (
      sim as unknown as {
        pools: {
          slalomGates: {
            add: (
              segmentId: number,
              posX: number,
              posY: number,
              posZ: number,
              yawRad: number,
              halfWidth: number,
              colorCode: number,
              leftPosY?: number,
              rightPosY?: number,
              markerStyle?: number,
            ) => number;
          };
        };
      }
    ).pools.slalomGates;
    const synthIdx = slalomPool.add(
      pipeGates.segmentIds[0]!,
      pipeGates.posX[0]!,
      pipeGates.posY[0]!,
      pipeGates.posZ[0]! - 12,
      pipeGates.yawRad[0]!,
      8.5,
      0,
      pipeGates.leftPosY[0]!,
      pipeGates.rightPosY[0]!,
      1,
    );
    expect(synthIdx).toBeGreaterThanOrEqual(0);
    renderer.sync(sim.getState(), 1.0, 1 / 60, 50);
    expect(pool.count).toBe(pipeScoring * 2);
    expect(outlinePool.count).toBe(pipeScoring * 2);
    expect(copingPool.count).toBe(2);
    expect(copingOutlinePool.count).toBe(2);

    // Verify wind-phase advances while playing and freezes cleanly on CopingMarkerPool when paused
    const copingPhaseUniform = copingOutlineMat.uniforms.uFlagWindPhase as { value: number };
    const phaseBeforeStep = copingPhaseUniform.value;
    sim.setPaused(false);
    sim.step(1 / 60, intent);
    renderer.sync(sim.getState(), 1.0, 1 / 60, 50);
    const phaseAfterStep = copingPhaseUniform.value;
    expect(phaseAfterStep).toBeGreaterThan(phaseBeforeStep);
    expect(uPhase.value).toBe(phaseAfterStep);
    sim.setPaused(true);
    renderer.sync(sim.getState(), 1.0, 1 / 60, 50);
    expect(copingPhaseUniform.value).toBe(phaseAfterStep);
    expect(uPhase.value).toBe(phaseAfterStep);

    // Clipping the left pole of gate 0 bends only instance 0 while keeping instance 1 upright
    const g0 = sim.getState().entities.slalomGates;
    const gx = g0.posX[0]!;
    const gy = g0.posY[0]!;
    const gz = g0.posZ[0]!;
    const gyaw = g0.yawRad[0]!;
    const hw = g0.halfWidth[0]!;
    const rX = Math.cos(gyaw);
    const rZ = -Math.sin(gyaw);
    const fX = -Math.sin(gyaw);
    const fZ = -Math.cos(gyaw);
    const stMut = sim.getState() as unknown as {
      currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number; speed: number };
      surfaceSample: { segmentId: number; s: number };
    };
    const px = gx - rX * hw;
    const pz = gz - rZ * hw;
    const sClip = sim.sampleSurface(px, pz);
    stMut.currSkier.posX = px - fX * 0.5;
    stMut.currSkier.posY = gy;
    stMut.currSkier.posZ = pz - fZ * 0.5;
    stMut.currSkier.velX = fX * 22;
    stMut.currSkier.velY = 0;
    stMut.currSkier.velZ = fZ * 22;
    stMut.currSkier.speed = 22;
    stMut.surfaceSample.segmentId = sClip.segmentId;
    stMut.surfaceSample.s = sClip.s;
    sim.setPaused(false);
    sim.savePreviousPoses();
    sim.step(1 / 60, intent);
    renderer.sync(sim.getState(), 1.0, 1 / 60, 50);
    expect(Math.hypot(bendAttr.getX(0), bendAttr.getY(0))).toBeGreaterThan(0.15);
    expect(Math.hypot(bendAttr.getX(1), bendAttr.getY(1))).toBe(0);
    sim.setPaused(true);

    expect(renderer.runLeakCheck(0, true).totalLeaks).toBe(0);
    renderer.dispose();
    const stats = renderer.getGraphicsTracker().getStats();
    expect(stats.activeObjects + stats.cachedObjects).toBe(0);
    expect(stats.activeGeometries + stats.cachedGeometries).toBe(0);
    expect(stats.activeMaterials + stats.cachedMaterials).toBe(0);
    expect(stats.activeTextures + stats.cachedTextures).toBe(0);
    sim.dispose();
  });

  it('builds sleek snow-park coping marker pole (~1.65–1.85 m, cobalt-blue & gold, castShadow=false on outline, 0 GPU leaks)', () => {
    // 1. Verify cobalt-blue & warm-gold boundary pennant artwork contains NO red scoring cloth
    const recordedColors: string[] = [];
    const recGrad = {
      addColorStop: (_offset: number, color: string) => {
        recordedColors.push(color);
      },
    };
    const recTarget: Record<string, unknown> = {
      fillStyle: '#000000',
      strokeStyle: '#000000',
      lineWidth: 1,
      lineJoin: 'round',
      lineCap: 'round',
      createLinearGradient: () => recGrad,
      createRadialGradient: () => recGrad,
    };
    const recCtx = new Proxy(recTarget, {
      set(obj, prop, value) {
        if ((prop === 'fillStyle' || prop === 'strokeStyle') && typeof value === 'string') {
          recordedColors.push(value);
        }
        obj[prop as string] = value;
        return true;
      },
      get(obj, prop) {
        if (prop in obj) return obj[prop as string];
        return (...args: unknown[]) => {
          for (const arg of args) {
            if (typeof arg === 'number') {
              expect(Number.isFinite(arg)).toBe(true);
            }
          }
          return undefined;
        };
      },
    }) as unknown as CanvasRenderingContext2D;

    expect(() => drawCopingMarkerAtlas(recCtx)).not.toThrow();
    expect(recordedColors).toContain('#5b7396');
    expect(recordedColors).toContain('#43597a');
    expect(recordedColors).toContain('#f8ca4d');
    expect(recordedColors).not.toContain('#ef4438');
    expect(recordedColors).not.toContain('#d92d24');
    expect(recordedColors).not.toContain('#b51c17');

    // 2. Verify sleek geometry bounds (~1.65–1.85 m tall), finite attributes, and pinned aFlagWave
    const copingGeo = buildCopingMarkerPoleGeometry('TestCopingMarkerPole');
    const pos = copingGeo.getAttribute('position') as THREE.BufferAttribute;
    expect(pos.count / 3).toBeLessThanOrEqual(580);
    const norm = copingGeo.getAttribute('normal') as THREE.BufferAttribute;
    const uv = copingGeo.getAttribute('uv') as THREE.BufferAttribute;
    const smooth = copingGeo.getAttribute('aSmoothNormal') as THREE.BufferAttribute;
    const flagWave = copingGeo.getAttribute('aFlagWave') as THREE.BufferAttribute;
    expect(pos.count).toBeGreaterThan(0);
    expect(smooth).toBeDefined();
    expect(flagWave).toBeDefined();
    expect(flagWave.itemSize).toBe(2);
    expect(flagWave.count).toBe(pos.count);

    let rigidVerts = 0;
    let pennantVerts = 0;
    for (let i = 0; i < pos.count; i++) {
      expect(Number.isFinite(pos.getX(i))).toBe(true);
      expect(Number.isFinite(pos.getY(i))).toBe(true);
      expect(Number.isFinite(pos.getZ(i))).toBe(true);
      expect(Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i))).toBeCloseTo(1, 3);
      expect(uv.getX(i)).toBeGreaterThanOrEqual(0);
      expect(uv.getX(i)).toBeLessThanOrEqual(1);
      expect(uv.getY(i)).toBeGreaterThanOrEqual(0);
      expect(uv.getY(i)).toBeLessThanOrEqual(1);
      const u = flagWave.getX(i);
      if (pos.getY(i) < 0.8 || pos.getY(i) > 1.56) {
        expect(u).toBe(0);
        rigidVerts++;
      } else if (u > 0.05) {
        pennantVerts++;
      }
    }
    expect(rigidVerts).toBeGreaterThan(0);
    expect(pennantVerts).toBeGreaterThan(0);

    copingGeo.computeBoundingBox();
    const box = copingGeo.boundingBox!;
    expect(box.min.y).toBeCloseTo(COPING_MARKER_BASE_Y, 2);
    expect(box.max.y).toBeGreaterThanOrEqual(1.65);
    expect(box.max.y).toBeLessThanOrEqual(1.85);
    expect(box.max.y).toBeLessThan(SLALOM_POLE_TOP_Y);
    expect(box.max.x).toBeGreaterThan(COPING_MARKER_PENNANT_LENGTH_M - 0.12);
    expect(box.max.x).toBeLessThan(COPING_MARKER_PENNANT_LENGTH_M + 0.08);
    expect(box.min.x).toBeGreaterThan(-0.4);
    copingGeo.dispose();

    // 3. Verify asset caching, outline castShadow=false, shader hooks, and 0 GPU leaks at age > 20s
    let nowSec = 0;
    const tracker = new GraphicsTracker({ nowSec: () => nowSec });
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();
    const shared = createSharedToonMaterials(gfx);
    const baseOutline = createSmoothOutlineMaterial(gfx);
    const asset = createCopingMarkerModelAsset(gfx, shared, baseOutline);
    const instance = createCopingMarkerObject(gfx, asset, 'ParkCopingMarker_0');
    scene.add(instance.group);

    expect(instance.bodyMesh.castShadow).toBe(true);
    expect(instance.bodyMesh.customDepthMaterial).toBe(asset.depthMaterial);
    expect(instance.outlineMesh.castShadow).toBe(false);
    expect(instance.outlineMesh.receiveShadow).toBe(false);
    expect(asset.toonMaterial.name).toBe('CopingMarkerToonMaterial');
    expect(asset.outlineMaterial.name).toBe('CopingMarkerOutlineMaterial');
    expect(asset.depthMaterial.name).toBe('CopingMarkerDepthMaterial');
    expect(asset.outlineMaterial.uniforms.uOutlineWidth).toBe(baseOutline.uniforms.uOutlineWidth);

    nowSec = 25;
    expect(tracker.checkLeaks(20, true, scene).totalLeaks).toBe(0);

    gfx.disposeObject(instance.group);
    tracker.markAllForContextRestore();
    tracker.disposeAll();
    const stats = tracker.getStats();
    expect(stats.activeObjects + stats.cachedObjects).toBe(0);
    expect(stats.activeGeometries + stats.cachedGeometries).toBe(0);
    expect(stats.activeMaterials + stats.cachedMaterials).toBe(0);
    expect(stats.activeTextures + stats.cachedTextures).toBe(0);
  });

  it('paints blue compass-star 2x gates and crimson smiling-sun 3x gates with zero numerals and distinct pools', () => {
    const captureAtlasColors = (drawFn: (ctx: CanvasRenderingContext2D) => void): string[] => {
      const colors: string[] = [];
      let textCalls = 0;
      const grad = {
        addColorStop: (_offset: number, color: string) => {
          colors.push(color);
        },
      };
      const target: Record<string, unknown> = {
        fillStyle: '#000000',
        strokeStyle: '#000000',
        lineWidth: 1,
        lineJoin: 'round',
        lineCap: 'round',
        createLinearGradient: () => grad,
        createRadialGradient: () => grad,
        fillText: () => {
          textCalls++;
        },
        strokeText: () => {
          textCalls++;
        },
      };
      const ctx = new Proxy(target, {
        set(obj, prop, value) {
          if ((prop === 'fillStyle' || prop === 'strokeStyle') && typeof value === 'string') {
            colors.push(value);
          }
          obj[prop as string] = value;
          return true;
        },
        get(obj, prop) {
          if (prop in obj) return obj[prop as string];
          return () => undefined;
        },
      }) as unknown as CanvasRenderingContext2D;
      drawFn(ctx);
      expect(textCalls).toBe(0);
      return colors;
    };

    const blue2xColors = captureAtlasColors(drawSlalomGateAtlas);
    expect(blue2xColors).toContain('#38a6ff');
    expect(blue2xColors).toContain('#2284f0');
    expect(blue2xColors).not.toContain('#ef4438');
    expect(blue2xColors).not.toContain('#d92d24');

    const crimson3xColors = captureAtlasColors(drawTripleSlalomGateAtlas);
    expect(crimson3xColors).toContain('#ef4438');
    expect(crimson3xColors).toContain('#d92d24');
    expect(crimson3xColors).not.toContain('#38a6ff');
    expect(crimson3xColors).not.toContain('#2284f0');

    const sim = new SkiSimulation({ seed: 101, startStageId: 'sunny-blue' });
    const eventBus = new EventBus<SimEventMap>();
    const renderer = new ThreeRenderer(null, eventBus, undefined, { headless: true });

    const gates = sim.getState().entities.slalomGates;
    let base2xCount = 0;
    let base3xCount = 0;
    for (let i = 0; i < gates.count; i++) {
      if (gates.markerStyle[i] === 1) continue;
      if ((gates.pointMultiplier[i] ?? 2) >= 2.5) base3xCount++;
      else base2xCount++;
    }
    const slalomPool = (
      sim as unknown as {
        pools: {
          slalomGates: {
            add: (
              segmentId: number,
              posX: number,
              posY: number,
              posZ: number,
              yawRad: number,
              halfWidth: number,
              colorCode: number,
              leftPosY?: number,
              rightPosY?: number,
              markerStyle?: number,
              tiltRad?: number,
              pointMultiplier?: number,
            ) => number;
          };
        };
      }
    ).pools.slalomGates;
    const segId = gates.segmentIds[0] ?? 1;
    slalomPool.add(segId, 0, 0, -40, 0, 3.5, 0, 0, 0, 0, 0, 3);
    renderer.sync(sim.getState(), 1.0, 1 / 60, 50);

    const pool2x = renderer.scene.getObjectByName('SlalomPolePool') as THREE.InstancedMesh;
    const pool3x = renderer.scene.getObjectByName('SlalomPole3xPool') as THREE.InstancedMesh;
    const out3x = renderer.scene.getObjectByName('SlalomPole3xPool_Outline') as THREE.InstancedMesh;
    expect(pool2x.count).toBe(base2xCount * 2);
    expect(pool3x.count).toBe((base3xCount + 1) * 2);
    expect(out3x.count).toBe((base3xCount + 1) * 2);
    expect(pool3x.castShadow).toBe(true);
    expect(out3x.castShadow).toBe(false);
    expect(pool3x.frustumCulled).toBe(false);
    expect(out3x.frustumCulled).toBe(false);
    expect(pool3x.customDepthMaterial!.name).toBe('SlalomGate3xDepthMaterial');
    expect((pool3x.material as THREE.Material).name).toBe('SlalomGate3xToonMaterial');
    expect((out3x.material as THREE.Material).name).toBe('SlalomGate3xOutlineMaterial');

    // Verify synchronized wind phase between 2x and 3x pools
    const out2xMat = (renderer.scene.getObjectByName('SlalomPolePool_Outline') as THREE.InstancedMesh)
      .material as THREE.ShaderMaterial;
    const out3xMat = out3x.material as THREE.ShaderMaterial;
    expect((out3xMat.uniforms.uFlagWindPhase as { value: number }).value).toBe(
      (out2xMat.uniforms.uFlagWindPhase as { value: number }).value,
    );

    // Clip the injected 3x gate's left pole (last instance pair) and confirm bend updates only its poles
    const bend3x = pool3x.geometry.getAttribute('aPoleBend') as THREE.InstancedBufferAttribute;
    const injectedL = base3xCount * 2;
    const injectedR = injectedL + 1;
    const stMut = sim.getState() as unknown as {
      currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number; speed: number };
      surfaceSample: { segmentId: number; s: number };
    };
    const px = -3.5;
    const pz = -40;
    const sClip = sim.sampleSurface(px, pz);
    stMut.currSkier.posX = px;
    stMut.currSkier.posY = 0;
    stMut.currSkier.posZ = pz + 0.5;
    stMut.currSkier.velX = 0;
    stMut.currSkier.velY = 0;
    stMut.currSkier.velZ = -22;
    stMut.currSkier.speed = 22;
    stMut.surfaceSample.segmentId = sClip.segmentId;
    stMut.surfaceSample.s = sClip.s;
    sim.setPaused(false);
    sim.savePreviousPoses();
    sim.step(1 / 60, createMutablePlayerIntent());
    renderer.sync(sim.getState(), 1.0, 1 / 60, 50);
    expect(Math.hypot(bend3x.getX(injectedL), bend3x.getY(injectedL))).toBeGreaterThan(0.15);
    expect(Math.hypot(bend3x.getX(injectedR), bend3x.getY(injectedR))).toBe(0);

    // Advance well past spring-back decay (zeta*omega = 1.22/s => ~4.3s) and verify slalom3xBendDirty flushes back to 0
    for (let k = 0; k < 260; k++) {
      sim.savePreviousPoses();
      sim.step(1 / 60, createMutablePlayerIntent());
      renderer.sync(sim.getState(), 1.0, 1 / 60, 50);
    }
    expect(Math.hypot(bend3x.getX(injectedL), bend3x.getY(injectedL))).toBeLessThan(0.02);

    // Mutate only pointMultiplier in place on the injected gate and confirm checksum re-routes 3x -> 2x
    const slalomPoolMult = (
      sim as unknown as {
        pools: { slalomGates: { count: number; pointMultiplier: Float32Array } };
      }
    ).pools.slalomGates;
    slalomPoolMult.pointMultiplier[slalomPoolMult.count - 1] = 2;
    renderer.sync(sim.getState(), 1.0, 1 / 60, 50);
    expect(pool2x.count).toBe((base2xCount + 1) * 2);
    expect(pool3x.count).toBe(base3xCount * 2);

    // Also verify createTripleSlalomGateAssets disposes cleanly with 0 leaks
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    const baseOutline = createSmoothOutlineMaterial(gfx);
    const assets3x = createTripleSlalomGateAssets(gfx, shared, baseOutline);
    expect(assets3x.atlasTexture.name).toContain('SlalomGate3xAtlasTex');
    tracker.markAllForContextRestore();
    tracker.disposeAll();

    expect(renderer.runLeakCheck(0, true).totalLeaks).toBe(0);
    renderer.dispose();
    sim.dispose();
  });

  it('renders banked left/right-third gate poles strictly parallel and tilted inward across halfpipes and side spurs with matching outlines and 0 GPU leaks', () => {
    const eventBus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({
      seed: 1042,
      startStageId: 'sunny-blue',
      gameMode: 'endless',
      forkMode: 'lock',
      progressiveDifficulty: false,
    });
    const renderer = new ThreeRenderer(null, eventBus, undefined, { headless: true });

    const lean = SLALOM_POLE_OUTWARD_LEAN_RAD;
    const localPoleAxis = new THREE.Vector3(-Math.sin(lean), Math.cos(lean), 0);
    const matL = new THREE.Matrix4();
    const matR = new THREE.Matrix4();
    const outMatL = new THREE.Matrix4();
    const outMatR = new THREE.Matrix4();
    const rotMat = new THREE.Matrix4();
    const axisL = new THREE.Vector3();
    const axisR = new THREE.Vector3();
    const expectedAxis = new THREE.Vector3();

    const configs = [
      { label: 'halfpipe', seed: 1042, terrainExperiment: { kind: 'halfpipe' as const } },
      {
        label: 'powderGully',
        seed: 1042,
        terrainExperiment: { kind: 'sideSpur' as const, spurTheme: 'powderGully' as const, sideSign: 1 as const },
      },
      {
        label: 'treeHalfpipe',
        seed: 3141,
        terrainExperiment: { kind: 'sideSpur' as const, spurTheme: 'treeHalfpipe' as const, sideSign: 1 as const },
      },
    ];

    let sawBankedGate = false;
    let sawUprightGate = false;

    for (const cfg of configs) {
      sim.reset(cfg.seed, 'skier_fox', {
        gameMode: 'endless',
        startStageId: 'sunny-blue',
        forkMode: 'lock',
        progressiveDifficulty: false,
        terrainExperiment: cfg.terrainExperiment,
      });
      renderer.sync(sim.getState(), 1.0, 1 / 60, 50);

      const pool = renderer.scene.getObjectByName('SlalomPolePool') as THREE.InstancedMesh;
      const outlinePool = renderer.scene.getObjectByName('SlalomPolePool_Outline') as THREE.InstancedMesh;
      const gates = sim.getState().entities.slalomGates;
      let dstPair = 0;

      for (let i = 0; i < gates.count; i++) {
        if (gates.markerStyle[i] === 1) continue;
        const idxL = dstPair * 2;
        const idxR = idxL + 1;
        dstPair++;

        pool.getMatrixAt(idxL, matL);
        pool.getMatrixAt(idxR, matR);
        outlinePool.getMatrixAt(idxL, outMatL);
        outlinePool.getMatrixAt(idxR, outMatR);
        expect(outMatL.elements).toEqual(matL.elements);
        expect(outMatR.elements).toEqual(matR.elements);

        rotMat.extractRotation(matL);
        axisL.copy(localPoleAxis).applyMatrix4(rotMat).normalize();
        rotMat.extractRotation(matR);
        axisR.copy(localPoleAxis).applyMatrix4(rotMat).normalize();

        const yaw = gates.yawRad[i]!;
        const tiltRad = gates.tiltRad[i]!;
        const rightX = Math.cos(yaw);
        const rightZ = -Math.sin(yaw);

        if (Math.abs(tiltRad) > 1e-4) {
          sawBankedGate = true;
          expect(axisL.dot(axisR), `${cfg.label} gate#${i} parallel`).toBeGreaterThan(0.9999);
          expectedAxis
            .set(-Math.sin(tiltRad) * rightX, Math.cos(tiltRad), -Math.sin(tiltRad) * rightZ)
            .normalize();
          expect(axisL.dot(expectedAxis), `${cfg.label} gate#${i} left axis`).toBeGreaterThan(0.9999);
          expect(axisR.dot(expectedAxis), `${cfg.label} gate#${i} right axis`).toBeGreaterThan(0.9999);
          // Positive tiltRad leans inward (-right) on right third; negative leans inward (+right) on left third
          const inwardDot = axisL.x * rightX + axisL.z * rightZ;
          expect(Math.sign(inwardDot), `${cfg.label} gate#${i} inward lean`).toBe(-Math.sign(tiltRad));
        } else {
          sawUprightGate = true;
          expectedAxis
            .set(-Math.sin(lean) * rightX, Math.cos(lean), -Math.sin(lean) * rightZ)
            .normalize();
          expect(axisL.dot(expectedAxis), `${cfg.label} gate#${i} default left splay`).toBeGreaterThan(0.9999);
          expectedAxis
            .set(Math.sin(lean) * rightX, Math.cos(lean), Math.sin(lean) * rightZ)
            .normalize();
          expect(axisR.dot(expectedAxis), `${cfg.label} gate#${i} default right splay`).toBeGreaterThan(0.9999);
        }
      }
      expect(dstPair).toBeGreaterThan(0);
    }

    expect(sawBankedGate).toBe(true);
    expect(sawUprightGate).toBe(true);
    expect(renderer.runLeakCheck(0, true).totalLeaks).toBe(0);
    renderer.dispose();
    sim.dispose();
  });
});
