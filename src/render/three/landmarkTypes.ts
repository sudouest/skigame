import type * as THREE from 'three';
import type { LandmarkYawPolicy } from '../../content/types';
import type { SegmentLandmarkRequirement } from '../../sim/contracts';

export interface ChimneyEmitterAnchor {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly tiltX: number;
  readonly tiltZ: number;
  readonly puffScale?: number;
}

export interface LandmarkInstanceHandle {
  readonly group: THREE.Group;
  readonly configure?: (lm: SegmentLandmarkRequirement, segmentSeed: number) => void;
}

export interface LandmarkModelDef {
  readonly id: string;
  readonly poolCapacity: number;
  readonly yawPolicy: LandmarkYawPolicy;
  readonly smokeAnchors?: readonly ChimneyEmitterAnchor[];
  readonly createInstance: (index: number) => LandmarkInstanceHandle;
}
