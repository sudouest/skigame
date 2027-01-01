import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { EventBus } from '../../../core/eventBus';
import type { ReadonlySimState, SimEvents } from '../../../sim/contracts';
import { createStubSimState, createStubSkierPose } from '../../../test/simTestFixtures';
import { CarveSprayVfx } from '../carveSprayVfx';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { createSmoothOutlineMaterial } from '../outlineShader';
import { ThreeRenderer } from '../renderer';
import { SkierRig } from '../skierRig';
import { createSharedToonMaterials } from '../toonMaterials';

function makeState(
  skierId: string,
  overrides: {
    tickCount?: number;
    elapsedSec?: number;
    speed?: number;
    velX?: number;
    velY?: number;
    velZ?: number;
    headingRad?: number;
    carveAngleRad?: number;
    brakeAmount?: number;
    tuckAmount?: number;
    grounded?: boolean;
    walking?: boolean;
    walkPhaseRad?: number;
    poling?: boolean;
    polingPhaseRad?: number;
    carriedCount?: number;
    skierState?: 'skiing' | 'wipeout' | 'recovering' | 'airlift';
    angelPhase?: 'none' | 'descending' | 'departing';
    blizzardIntensity?: number;
    windLateral?: number;
  } = {},
): ReadonlySimState {
  const speed = overrides.speed ?? 18;
  const pose = createStubSkierPose({
    posZ: -10,
    speed,
    velX: overrides.velX ?? 0,
    velZ: overrides.velZ ?? -speed,
    velY: overrides.velY ?? -2,
    headingRad: overrides.headingRad ?? 0,
    carveAngleRad: overrides.carveAngleRad ?? 0,
    brakeAmount: overrides.brakeAmount ?? 0,
    braking: (overrides.brakeAmount ?? 0) > 0.1,
    tuckAmount: overrides.tuckAmount ?? 0,
    grounded: overrides.grounded ?? true,
    walking: overrides.walking ?? false,
    walkPhaseRad: overrides.walkPhaseRad ?? 0,
    poling: overrides.poling ?? false,
    polingPhaseRad: overrides.polingPhaseRad ?? 0,
  });

  const base = createStubSimState({
    tickCount: overrides.tickCount ?? 10,
    elapsedSec: overrides.elapsedSec ?? 1,
    skierId,
    skierState: overrides.skierState ?? 'skiing',
    prevSkier: pose,
    currSkier: pose,
    carriedCount: overrides.carriedCount ?? 0,
  });

  return {
    ...base,
    activeWeather: {
      ...base.activeWeather,
      blizzardIntensity: overrides.blizzardIntensity ?? 0,
      windLateral: overrides.windLateral ?? 0,
    },
    campaign: {
      ...base.campaign,
      transition: {
        ...base.campaign.transition,
        angelPhase: overrides.angelPhase ?? 'none',
        angelProgress: overrides.angelPhase === 'descending' ? 0.4 : 0,
      },
    },
  };
}

function assertAllTransformsFinite(root: THREE.Object3D): void {
  root.traverse((obj) => {
    expect(Number.isFinite(obj.position.x)).toBe(true);
    expect(Number.isFinite(obj.position.y)).toBe(true);
    expect(Number.isFinite(obj.position.z)).toBe(true);
    expect(Number.isFinite(obj.rotation.x)).toBe(true);
    expect(Number.isFinite(obj.rotation.y)).toBe(true);
    expect(Number.isFinite(obj.rotation.z)).toBe(true);
    expect(Number.isFinite(obj.scale.x)).toBe(true);
    expect(Number.isFinite(obj.scale.y)).toBe(true);
    expect(Number.isFinite(obj.scale.z)).toBe(true);
  });
}

function createRigFixture(skierId: string) {
  const tracker = new GraphicsTracker();
  const gfx = new GraphicsUtils(tracker);
  const scene = new THREE.Scene();
  const shared = createSharedToonMaterials(gfx);
  const outlineMat = createSmoothOutlineMaterial(gfx);
  const rig = new SkierRig(gfx, shared, outlineMat, skierId);
  scene.add(rig.rootGroup);
  return {
    tracker,
    scene,
    rig,
    cleanup(): void {
      rig.dispose();
      tracker.disposeAll();
    },
  };
}

describe('Playable skier procedural animations', () => {
  it('Fox: tail streams back, counterbalances turns, lowers on lift-off, raises on landing; scarf trails opposite motion with turbulent flutter', () => {
    const f = createRigFixture('skier_fox');
    try {
      const upper = f.rig.rootGroup.getObjectByName('SkierUpperBodyGroup') as THREE.Group;
      const tail0 = f.rig.rootGroup.getObjectByName('SkierFoxTail_0Group') as THREE.Group;
      const tail1 = f.rig.rootGroup.getObjectByName('SkierFoxTail_1Group') as THREE.Group;
      const tail2 = f.rig.rootGroup.getObjectByName('SkierFoxTail_2Group') as THREE.Group;
      const scarf0 = f.rig.rootGroup.getObjectByName('SkierFoxScarf_0Group') as THREE.Group;
      const scarf2 = f.rig.rootGroup.getObjectByName('SkierFoxScarf_2Group') as THREE.Group;
      const scarf3 = f.rig.rootGroup.getObjectByName('SkierFoxScarf_3Group') as THREE.Group;
      expect(tail0 && tail1 && tail2 && scarf0 && scarf2 && scarf3).toBeTruthy();

      // 1. Straight forward motion: tail points straight back (+Z)
      for (let i = 0; i < 30; i++) {
        f.rig.sync(makeState('skier_fox', { tickCount: i + 1, speed: 25, carveAngleRad: 0 }), 1, 1 / 60);
      }
      expect(Math.abs(tail0.rotation.y)).toBeLessThan(0.15);
      expect(Math.abs(tail1.rotation.y)).toBeLessThan(0.15);
      f.rig.rootGroup.updateMatrixWorld(true);
      const tipLocal = new THREE.Vector3(0, 0, 0.25)
        .applyMatrix4(tail2.matrixWorld)
        .applyMatrix4(upper.matrixWorld.clone().invert());
      expect(tipLocal.z).toBeGreaterThan(0.55);
      expect(Math.abs(tipLocal.x)).toBeLessThan(0.2);

      // 2. Right vs left carve counterbalance
      for (let i = 0; i < 35; i++) {
        f.rig.sync(makeState('skier_fox', { tickCount: 35 + i, carveAngleRad: 0.45, speed: 24 }), 1, 1 / 60);
      }
      const rightTailYaw = tail0.rotation.y + tail1.rotation.y + tail2.rotation.y;

      for (let i = 0; i < 45; i++) {
        f.rig.sync(makeState('skier_fox', { tickCount: 80 + i, carveAngleRad: -0.45, speed: 24 }), 1, 1 / 60);
      }
      const leftTailYaw = tail0.rotation.y + tail1.rotation.y + tail2.rotation.y;

      expect(rightTailYaw).toBeLessThan(-0.25);
      expect(leftTailYaw).toBeGreaterThan(0.25);

      // 3. Jump lift-off lowers tail (+rx), landing raises tail (-rx)
      for (let i = 0; i < 20; i++) {
        f.rig.sync(makeState('skier_fox', { tickCount: 130 + i, grounded: true, speed: 22 }), 1, 1 / 60);
      }
      let peakLiftOffPitch = -Infinity;
      for (let i = 0; i < 14; i++) {
        f.rig.sync(
          makeState('skier_fox', { tickCount: 155 + i, grounded: false, velY: 6, speed: 22 }),
          1,
          1 / 60,
        );
        peakLiftOffPitch = Math.max(
          peakLiftOffPitch,
          tail0.rotation.x + tail1.rotation.x + tail2.rotation.x,
        );
      }
      expect(peakLiftOffPitch).toBeGreaterThan(0.15);

      for (let i = 0; i < 14; i++) {
        f.rig.sync(
          makeState('skier_fox', { tickCount: 170 + i, grounded: false, velY: -10, speed: 22 }),
          1,
          1 / 60,
        );
      }
      let minLandingPitch = Infinity;
      for (let i = 0; i < 16; i++) {
        f.rig.sync(
          makeState('skier_fox', { tickCount: 185 + i, grounded: true, velY: -2, speed: 22 }),
          1,
          1 / 60,
        );
        minLandingPitch = Math.min(
          minLandingPitch,
          tail0.rotation.x + tail1.rotation.x + tail2.rotation.x,
        );
      }
      expect(minLandingPitch).toBeLessThan(peakLiftOffPitch - 0.35);
      expect(minLandingPitch).toBeLessThan(0);

      // 4. Scarf aligns opposite direction of motion (lateral drift & vertical motion)
      for (let i = 0; i < 30; i++) {
        f.rig.sync(
          makeState('skier_fox', { tickCount: 200 + i, velX: 14, velZ: -20, velY: 0, speed: 24 }),
          1,
          1 / 60,
        );
      }
      const driftRightScarfYaw = scarf0.rotation.y;
      for (let i = 0; i < 30; i++) {
        f.rig.sync(
          makeState('skier_fox', { tickCount: 240 + i, velX: -14, velZ: -20, velY: 0, speed: 24 }),
          1,
          1 / 60,
        );
      }
      const driftLeftScarfYaw = scarf0.rotation.y;
      expect(driftRightScarfYaw).toBeLessThan(-0.2);
      expect(driftLeftScarfYaw).toBeGreaterThan(0.2);

      for (let i = 0; i < 30; i++) {
        f.rig.sync(
          makeState('skier_fox', { tickCount: 280 + i, velX: 0, velZ: -20, velY: 10, grounded: false, speed: 22 }),
          1,
          1 / 60,
        );
      }
      const risingPitch = scarf0.rotation.x;
      for (let i = 0; i < 30; i++) {
        f.rig.sync(
          makeState('skier_fox', { tickCount: 320 + i, velX: 0, velZ: -20, velY: -10, grounded: false, speed: 22 }),
          1,
          1 / 60,
        );
      }
      const fallingPitch = scarf0.rotation.x;
      expect(risingPitch).toBeGreaterThan(fallingPitch + 0.3);

      // 5. Turbulent multi-axis flutter (rx, ry, rz twist) and backpack clearance with carried presents
      const rxSamples = new Set<string>();
      const rySamples = new Set<string>();
      const rzSamples = new Set<string>();
      for (let i = 0; i < 40; i++) {
        f.rig.sync(
          makeState('skier_fox', {
            tickCount: 360 + i,
            velX: -12,
            velZ: -28,
            speed: 30,
            blizzardIntensity: 0.6,
            carriedCount: 8,
          }),
          1,
          1 / 60,
        );
        expect(scarf0.rotation.y).toBeLessThanOrEqual(0.0801);
        rxSamples.add(scarf3.rotation.x.toFixed(2));
        rySamples.add(scarf3.rotation.y.toFixed(2));
        rzSamples.add(scarf3.rotation.z.toFixed(2));
      }
      expect(rxSamples.size).toBeGreaterThan(5);
      expect(rySamples.size).toBeGreaterThan(5);
      expect(rzSamples.size).toBeGreaterThan(5);
      expect(Math.abs(scarf2.rotation.x - scarf3.rotation.x)).toBeGreaterThan(0.01);
    } finally {
      f.cleanup();
    }
  });

  it('Jackalope: ripples twin 4-seg scarves opposite motion with turbulent flutter, folds ears at speed, perks in air, and uses pole-free pose', () => {
    const j = createRigFixture('skier_jackalope');
    const fx = createRigFixture('skier_fox');
    try {
      const upper0 = j.rig.rootGroup.getObjectByName('SkierJackalopeUpperScarf_0Group') as THREE.Group;
      const upper3 = j.rig.rootGroup.getObjectByName('SkierJackalopeUpperScarf_3Group') as THREE.Group;
      const lower3 = j.rig.rootGroup.getObjectByName('SkierJackalopeLowerScarf_3Group') as THREE.Group;
      const earL = j.rig.rootGroup.getObjectByName('SkierJackalopeEar_LGroup') as THREE.Group;
      const earR = j.rig.rootGroup.getObjectByName('SkierJackalopeEar_RGroup') as THREE.Group;
      const jLeftArm = j.rig.rootGroup.getObjectByName('SkierLeftArmGroup') as THREE.Group;
      const fLeftArm = fx.rig.rootGroup.getObjectByName('SkierLeftArmGroup') as THREE.Group;
      expect(upper0 && upper3 && lower3 && earL && earR).toBeTruthy();

      // Divergent multi-axis chaotic ribbons at high speed
      let maxRibbonDiff = 0;
      const twistSamples = new Set<string>();
      for (let i = 0; i < 45; i++) {
        j.rig.sync(makeState('skier_jackalope', { tickCount: i + 1, speed: 40, blizzardIntensity: 0.4 }), 1, 1 / 60);
        fx.rig.sync(makeState('skier_fox', { tickCount: i + 1, speed: 40 }), 1, 1 / 60);
        const diff =
          Math.abs(upper3.rotation.x - lower3.rotation.x) +
          Math.abs(upper3.rotation.y - lower3.rotation.y);
        maxRibbonDiff = Math.max(maxRibbonDiff, diff);
        twistSamples.add(upper3.rotation.z.toFixed(2));
      }
      const fastEarRx = earL.rotation.x;
      expect(maxRibbonDiff).toBeGreaterThan(0.5);
      expect(twistSamples.size).toBeGreaterThan(5);
      // Pole-free arm sweeps back unlike Fox's forward/neutral pole pose
      expect(jLeftArm.rotation.x).toBeLessThan(fLeftArm.rotation.x - 0.35);

      // Lateral drift aims scarf opposite direction of motion; carried gifts clamp seg0 yaw
      for (let i = 0; i < 30; i++) {
        j.rig.sync(
          makeState('skier_jackalope', { tickCount: 50 + i, velX: 16, velZ: -24, speed: 29 }),
          1,
          1 / 60,
        );
      }
      expect(upper0.rotation.y).toBeLessThan(-0.2);
      j.rig.sync(
        makeState('skier_jackalope', { tickCount: 85, velX: -16, velZ: -24, speed: 29, carriedCount: 8 }),
        1,
        1 / 60,
      );
      expect(upper0.rotation.y).toBeLessThanOrEqual(0.0801);

      // Slow speed perks ears upright relative to 40 m/s
      for (let i = 0; i < 45; i++) {
        j.rig.sync(makeState('skier_jackalope', { tickCount: 90 + i, speed: 4 }), 1, 1 / 60);
      }
      const slowEarRx = earL.rotation.x;
      expect(fastEarRx).toBeGreaterThan(slowEarRx + 0.4);

      // Airborne perks ears even higher and triggers compact aerial tuck
      for (let i = 0; i < 30; i++) {
        j.rig.sync(
          makeState('skier_jackalope', { tickCount: 140 + i, speed: 32, grounded: false }),
          1,
          1 / 60,
        );
      }
      expect(earL.rotation.x).toBeLessThan(0);
      expect(earR.rotation.x).toBeLessThan(0);
      expect(jLeftArm.rotation.x).toBeGreaterThan(0.4);
    } finally {
      j.cleanup();
      fx.cleanup();
    }
  });

  it('Badger: lantern pendulum swings back at speed, forward on brake, and laterally on carve', () => {
    const b = createRigFixture('skier_badger');
    try {
      const lantern = b.rig.rootGroup.getObjectByName('SkierBadgerLanternGroup') as THREE.Group;
      const glow = b.rig.rootGroup.getObjectByName('SkierRightArmGlow') as THREE.Mesh;
      expect(lantern && glow).toBeTruthy();

      for (let i = 0; i < 50; i++) {
        b.rig.sync(makeState('skier_badger', { tickCount: i + 1, speed: 26 }), 1, 1 / 60);
      }
      const speedPitch = lantern.rotation.x;
      expect(speedPitch).toBeLessThan(-0.15);

      for (let i = 0; i < 50; i++) {
        b.rig.sync(
          makeState('skier_badger', { tickCount: 60 + i, speed: 8, brakeAmount: 1.0 }),
          1,
          1 / 60,
        );
      }
      const brakePitch = lantern.rotation.x;
      expect(brakePitch).toBeGreaterThan(speedPitch + 0.5);

      for (let i = 0; i < 45; i++) {
        b.rig.sync(
          makeState('skier_badger', { tickCount: 120 + i, speed: 20, carveAngleRad: 0.45 }),
          1,
          1 / 60,
        );
      }
      const rightCarveRoll = lantern.rotation.z;
      for (let i = 0; i < 65; i++) {
        b.rig.sync(
          makeState('skier_badger', { tickCount: 170 + i, speed: 20, carveAngleRad: -0.45 }),
          1,
          1 / 60,
        );
      }
      const leftCarveRoll = lantern.rotation.z;
      expect(rightCarveRoll).toBeLessThan(-0.15);
      expect(leftCarveRoll).toBeGreaterThan(0.15);
    } finally {
      b.cleanup();
    }
  });

  it('Gnome: 3-segment scarlet hat flops exaggeratedly on carves and bends strongly backward at speed', () => {
    const g = createRigFixture('skier_gnome');
    try {
      const hat0 = g.rig.rootGroup.getObjectByName('SkierGnomeHat_0Group') as THREE.Group;
      const hat1 = g.rig.rootGroup.getObjectByName('SkierGnomeHat_1Group') as THREE.Group;
      const hat2 = g.rig.rootGroup.getObjectByName('SkierGnomeHat_2Group') as THREE.Group;
      expect(hat0 && hat1 && hat2).toBeTruthy();

      let maxRightFlop = -Infinity;
      let maxBendBack = -Infinity;
      for (let i = 0; i < 55; i++) {
        g.rig.sync(
          makeState('skier_gnome', { tickCount: i + 1, speed: 32, carveAngleRad: 0.45 }),
          1,
          1 / 60,
        );
        maxBendBack = Math.max(maxBendBack, hat0.rotation.x + hat1.rotation.x + hat2.rotation.x);
        maxRightFlop = Math.max(maxRightFlop, hat0.rotation.z + hat1.rotation.z + hat2.rotation.z);
      }
      expect(maxBendBack).toBeGreaterThan(0.6);
      expect(maxRightFlop).toBeGreaterThan(0.65);

      let minLeftFlop = Infinity;
      let sawTipExceedBase = false;
      for (let i = 0; i < 70; i++) {
        g.rig.sync(
          makeState('skier_gnome', { tickCount: 60 + i, speed: 32, carveAngleRad: -0.45 }),
          1,
          1 / 60,
        );
        minLeftFlop = Math.min(minLeftFlop, hat0.rotation.z + hat1.rotation.z + hat2.rotation.z);
        if (Math.abs(hat2.rotation.z) > Math.abs(hat0.rotation.z)) {
          sawTipExceedBase = true;
        }
      }
      expect(minLeftFlop).toBeLessThan(-0.65);
      expect(sawTipExceedBase).toBe(true);
    } finally {
      g.cleanup();
    }
  });

  it('Shared whole-body: carve arms/twist, landing squash rebound, delivery cheer event, and finite states', () => {
    const f = createRigFixture('skier_fox');
    try {
      const upper = f.rig.rootGroup.getObjectByName('SkierUpperBodyGroup') as THREE.Group;
      const leftArm = f.rig.rootGroup.getObjectByName('SkierLeftArmGroup') as THREE.Group;
      const rightArm = f.rig.rootGroup.getObjectByName('SkierRightArmGroup') as THREE.Group;

      // 1. Dynamic carve arms + torso counter-twist
      f.rig.sync(makeState('skier_fox', { tickCount: 1, carveAngleRad: 0.45 }), 1, 1 / 60);
      expect(upper.rotation.y).toBeGreaterThan(0.08);
      expect(Math.abs(leftArm.rotation.z)).toBeGreaterThan(Math.abs(rightArm.rotation.z) + 0.15);

      // 2. Airborne -> grounded landing squash dips upper body and rebounds
      f.rig.sync(makeState('skier_fox', { tickCount: 2, grounded: true }), 1, 1 / 60);
      const baselineUpperY = upper.position.y;
      for (let i = 0; i < 20; i++) {
        f.rig.sync(
          makeState('skier_fox', { tickCount: 3 + i, grounded: false, velY: -12 }),
          1,
          1 / 60,
        );
      }
      let minLandY = Infinity;
      for (let i = 0; i < 12; i++) {
        f.rig.sync(makeState('skier_fox', { tickCount: 30 + i, grounded: true }), 1, 1 / 60);
        minLandY = Math.min(minLandY, upper.position.y);
      }
      expect(minLandY).toBeLessThan(baselineUpperY - 0.05);
      for (let i = 0; i < 50; i++) {
        f.rig.sync(makeState('skier_fox', { tickCount: 45 + i, grounded: true }), 1, 1 / 60);
      }
      expect(upper.position.y).toBeGreaterThan(minLandY + 0.04);

      // 3. Delivery cheer raises right arm and settles back after ~0.55 s
      const restingRightArmX = rightArm.rotation.x;
      f.rig.triggerDeliveryCheer();
      let peakCheerArmX = -Infinity;
      for (let i = 0; i < 16; i++) {
        f.rig.sync(makeState('skier_fox', { tickCount: 100 + i }), 1, 1 / 60);
        peakCheerArmX = Math.max(peakCheerArmX, rightArm.rotation.x);
      }
      expect(peakCheerArmX).toBeGreaterThan(1.8);
      for (let i = 0; i < 30; i++) {
        f.rig.sync(makeState('skier_fox', { tickCount: 120 + i }), 1, 1 / 30);
      }
      expect(Math.abs(rightArm.rotation.x - restingRightArmX)).toBeLessThan(0.25);

      // 4. Finite transforms across all modes and all 4 playable skiers
      for (const skierId of ['skier_fox', 'skier_jackalope', 'skier_badger', 'skier_gnome']) {
        f.rig.triggerStumble();
        for (const st of [
          makeState(skierId, { tickCount: 1, grounded: true, speed: 20 }),
          makeState(skierId, { tickCount: 2, walking: true, walkPhaseRad: 1.2, speed: 2 }),
          makeState(skierId, { tickCount: 3, grounded: false, velY: -10, speed: 28 }),
          makeState(skierId, { tickCount: 4, grounded: true, speed: 24 }),
          makeState(skierId, { tickCount: 5, skierState: 'wipeout', speed: 6 }),
          makeState(skierId, { tickCount: 6, skierState: 'airlift', speed: 4 }),
          makeState(skierId, { tickCount: 7, angelPhase: 'descending', speed: 0 }),
        ]) {
          f.rig.sync(st, 1, 1 / 30);
          assertAllTransformsFinite(f.rig.rootGroup);
        }
      }
    } finally {
      f.cleanup();
    }
  });

  it('ThreeRenderer triggers SkierRig delivery cheer on PRESENT_DELIVERED', () => {
    const bus = new EventBus<SimEvents>();
    const renderer = new ThreeRenderer(null, bus, undefined, { headless: true });
    try {
      const rightArm = renderer.scene.getObjectByName('SkierRightArmGroup') as THREE.Group;
      expect(rightArm).toBeDefined();
      const simState = makeState('skier_fox', { tickCount: 1 });
      renderer.sync(simState, 1, 1 / 60);
      bus.emit('PRESENT_DELIVERED', {
        deliveryZoneId: 'zone_1',
        countDelivered: 2,
        pointsAwarded: 200,
        totalScore: 200,
        timeBonusSec: 0,
        worldX: 0,
        worldY: 0,
        worldZ: -10,
      });
      let peakCheerArmX = -Infinity;
      for (let i = 0; i < 16; i++) {
        renderer.sync(makeState('skier_fox', { tickCount: 2 + i }), 1, 1 / 60);
        peakCheerArmX = Math.max(peakCheerArmX, rightArm.rotation.x);
      }
      expect(peakCheerArmX).toBeGreaterThan(1.8);
    } finally {
      renderer.dispose();
    }
  });

  it('animates poling across Fox/Gnome (double-pole), Badger (staff + upright lantern), and Jackalope (alternating pump) with CarveSprayVfx puffs and 0 GPU leaks', () => {
    // 1. Fox double-poling: synchronized arms forward at pi/2, backward at 3*pi/2, torso crunch, clean blend-back
    const fox = createRigFixture('skier_fox');
    try {
      const upper = fox.rig.rootGroup.getObjectByName('SkierUpperBodyGroup') as THREE.Group;
      const leftArm = fox.rig.rootGroup.getObjectByName('SkierLeftArmGroup') as THREE.Group;
      const rightArm = fox.rig.rootGroup.getObjectByName('SkierRightArmGroup') as THREE.Group;

      for (let i = 0; i < 30; i++) {
        fox.rig.sync(
          makeState('skier_fox', {
            tickCount: i + 1,
            speed: 8,
            poling: true,
            polingPhaseRad: Math.PI * 0.5,
          }),
          1,
          1 / 60,
        );
      }
      const reachLeftX = leftArm.rotation.x;
      const reachRightX = rightArm.rotation.x;
      const reachTorsoX = upper.rotation.x;
      expect(reachLeftX).toBeCloseTo(reachRightX, 4);
      expect(reachLeftX).toBeGreaterThan(0.45);

      for (let i = 0; i < 30; i++) {
        fox.rig.sync(
          makeState('skier_fox', {
            tickCount: 40 + i,
            speed: 8,
            poling: true,
            polingPhaseRad: Math.PI * 1.5,
          }),
          1,
          1 / 60,
        );
      }
      const pushLeftX = leftArm.rotation.x;
      const pushRightX = rightArm.rotation.x;
      const pushTorsoX = upper.rotation.x;
      expect(pushLeftX).toBeCloseTo(pushRightX, 4);
      expect(pushLeftX).toBeLessThan(-0.35);
      expect(pushTorsoX).toBeLessThan(reachTorsoX - 0.15);

      // Blend cleanly back to normal stance when poling ends
      for (let i = 0; i < 45; i++) {
        fox.rig.sync(makeState('skier_fox', { tickCount: 80 + i, speed: 15, poling: false }), 1, 1 / 60);
      }
      expect(Math.abs(leftArm.rotation.x)).toBeLessThan(0.25);
      expect(fox.tracker.checkLeaks(20, true, fox.scene).totalLeaks).toBe(0);
    } finally {
      fox.cleanup();
    }

    // 2. Gnome shares synchronized double-poling motion
    const gnome = createRigFixture('skier_gnome');
    try {
      const leftArm = gnome.rig.rootGroup.getObjectByName('SkierLeftArmGroup') as THREE.Group;
      const rightArm = gnome.rig.rootGroup.getObjectByName('SkierRightArmGroup') as THREE.Group;
      for (let i = 0; i < 35; i++) {
        gnome.rig.sync(
          makeState('skier_gnome', {
            tickCount: i + 1,
            speed: 7,
            poling: true,
            polingPhaseRad: Math.PI * 0.5,
          }),
          1,
          1 / 60,
        );
      }
      expect(leftArm.rotation.x).toBeCloseTo(rightArm.rotation.x, 4);
      expect(leftArm.rotation.x).toBeGreaterThan(0.4);
      assertAllTransformsFinite(gnome.rig.rootGroup);
    } finally {
      gnome.cleanup();
    }

    // 3. Badger: right-hand staff push + alternating left arm + finite upright lantern
    const badger = createRigFixture('skier_badger');
    try {
      const leftArm = badger.rig.rootGroup.getObjectByName('SkierLeftArmGroup') as THREE.Group;
      const rightArm = badger.rig.rootGroup.getObjectByName('SkierRightArmGroup') as THREE.Group;
      const lantern = badger.rig.rootGroup.getObjectByName('SkierBadgerLanternGroup') as THREE.Group;
      const upVec = new THREE.Vector3();
      for (let i = 0; i < 30; i++) {
        badger.rig.sync(
          makeState('skier_badger', {
            tickCount: i + 1,
            speed: 7,
            poling: true,
            polingPhaseRad: Math.PI * 0.5,
          }),
          1,
          1 / 60,
        );
      }
      expect(rightArm.rotation.x).toBeGreaterThan(0.3);
      expect(leftArm.rotation.x).toBeLessThan(-0.2);
      badger.rig.rootGroup.updateMatrixWorld(true);
      upVec.set(0, 1, 0).transformDirection(lantern.matrixWorld);
      expect(upVec.y).toBeGreaterThan(0.35);
      assertAllTransformsFinite(badger.rig.rootGroup);
    } finally {
      badger.cleanup();
    }

    // 4. Jackalope: alternating speed-skater arm pump
    const jack = createRigFixture('skier_jackalope');
    try {
      const leftArm = jack.rig.rootGroup.getObjectByName('SkierLeftArmGroup') as THREE.Group;
      const rightArm = jack.rig.rootGroup.getObjectByName('SkierRightArmGroup') as THREE.Group;
      for (let i = 0; i < 30; i++) {
        jack.rig.sync(
          makeState('skier_jackalope', {
            tickCount: i + 1,
            speed: 10,
            poling: true,
            polingPhaseRad: Math.PI * 0.5,
          }),
          1,
          1 / 60,
        );
      }
      expect(leftArm.rotation.x).toBeGreaterThan(0.2);
      expect(rightArm.rotation.x).toBeLessThan(-0.3);
      assertAllTransformsFinite(jack.rig.rootGroup);
    } finally {
      jack.cleanup();
    }

    // 5. CarveSprayVfx emits pole-plant snow puffs on stroke boundary and zero when not poling
    const vfxTracker = new GraphicsTracker();
    const vfxGfx = new GraphicsUtils(vfxTracker);
    const vfxScene = new THREE.Scene();
    const spray = new CarveSprayVfx(vfxGfx, vfxScene);
    try {
      spray.update(
        1 / 60,
        createStubSkierPose({ speed: 8, grounded: true, poling: false, polingPhaseRad: 0 }),
        'packed',
        0,
      );
      spray.update(
        1 / 60,
        createStubSkierPose({ speed: 8, grounded: true, poling: false, polingPhaseRad: Math.PI * 2.5 }),
        'packed',
        0,
      );
      expect(spray.instancedMesh.count).toBe(0);

      spray.update(
        1 / 60,
        createStubSkierPose({ speed: 8, grounded: true, poling: true, polingPhaseRad: 0.2 }),
        'packed',
        0,
      );
      expect(spray.instancedMesh.count).toBe(0);

      spray.update(
        1 / 60,
        createStubSkierPose({
          speed: 8,
          grounded: true,
          poling: true,
          polingPhaseRad: Math.PI * 2.1,
        }),
        'packed',
        0,
      );
      expect(spray.instancedMesh.count).toBeGreaterThanOrEqual(4);
    } finally {
      spray.dispose();
      vfxTracker.disposeAll();
    }
  });
});
