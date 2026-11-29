import * as THREE from 'three';
import { buildChimneySmokeQuadGeometry } from './chimneySmoke';
import type { GraphicsUtils } from './graphicsUtils';
import {
  buildMergedColoredGeometry,
  type ColoredGeometryPart,
} from './models/proceduralModelUtils';
import { createRockModelAssets, type RockModelAssets } from './models/rockModels';

export { buildMergedColoredGeometry, type ColoredGeometryPart };

export interface ProceduralMeshAssets {
  readonly rockModels: RockModelAssets;
  readonly cabinSmokeGeo: THREE.BufferGeometry;
}

/**
 * Builds and caches shared low-poly 3D procedural geometries under GraphicsTracker.
 */
export function createProceduralMeshAssets(gfx: GraphicsUtils): ProceduralMeshAssets {
  const rockModels = createRockModelAssets(gfx);
  const cabinSmokeGeo = buildChimneySmokeQuadGeometry('DeliveryCabinSmokeGeo');
  gfx.markAsCache(cabinSmokeGeo, cabinSmokeGeo.name);

  return {
    rockModels,
    cabinSmokeGeo,
  };
}
