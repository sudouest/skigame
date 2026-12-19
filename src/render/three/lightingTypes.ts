import type * as THREE from 'three';

export interface SharedLightingUniforms {
  readonly uBiomeTint: { value: THREE.Color };
  readonly uBlizzardDim: { value: number };
  readonly uShadowSnowTint: { value: THREE.Color };
  readonly uSkyTopColor: { value: THREE.Color };
  readonly uCliffColor: { value: THREE.Color };
  readonly uNightProgress: { value: number };
  readonly uNoiseOriginModXZ: { value: THREE.Vector2 };
  readonly uNoiseOriginModY: { value: number };
}
