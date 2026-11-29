import * as THREE from 'three';
import { buildChimneySmokeQuadGeometry } from './chimneySmoke';
import type { GraphicsUtils } from './graphicsUtils';
import {
  buildMergedColoredGeometry,
  type ColoredGeometryPart,
} from './models/proceduralModelUtils';
import { createRockModelAssets, type RockModelAssets } from './models/rockModels';

export { buildMergedColoredGeometry, type ColoredGeometryPart };

/**
 * Builds a wrapped holiday present mesh seated at y = 0 with box, lid overhang,
 * ribbon bands, and top bow.
 */
export function buildPresentGeometry(
  palette: readonly string[],
  golden: boolean,
  label: string,
): THREE.BufferGeometry {
  const boxColor = palette[0] ?? (golden ? '#ffb703' : '#e63946');
  const ribbonColor = palette[1] ?? (golden ? '#ffffff' : '#ffd166');
  const bowColor = palette[2] ?? (golden ? '#fb8500' : '#ffffff');

  const parts: ColoredGeometryPart[] = [
    // Main cube body seated on y = 0
    { geometry: new THREE.BoxGeometry(0.86, 0.72, 0.86), color: boxColor, ty: 0.36 },
    // Lid overhang
    { geometry: new THREE.BoxGeometry(0.94, 0.16, 0.94), color: boxColor, ty: 0.76 },
    // Cross ribbons
    { geometry: new THREE.BoxGeometry(0.96, 0.85, 0.2), color: ribbonColor, ty: 0.435 },
    { geometry: new THREE.BoxGeometry(0.2, 0.85, 0.96), color: ribbonColor, ty: 0.435 },
    // Bow knot + twin loops
    { geometry: new THREE.OctahedronGeometry(0.14, 0), color: bowColor, ty: 0.92 },
    { geometry: new THREE.BoxGeometry(0.28, 0.16, 0.14), color: bowColor, tx: -0.18, ty: 0.95, rz: 0.35 },
    { geometry: new THREE.BoxGeometry(0.28, 0.16, 0.14), color: bowColor, tx: 0.18, ty: 0.95, rz: -0.35 },
  ];

  if (golden) {
    parts.push({
      geometry: new THREE.OctahedronGeometry(0.18, 0),
      color: '#fff3b0',
      ty: 1.12,
    });
  }

  return buildMergedColoredGeometry(parts, label, true);
}

export interface ProceduralMeshAssets {
  readonly rockModels: RockModelAssets;
  readonly presentStdGeo: THREE.BufferGeometry;
  readonly presentGoldGeo: THREE.BufferGeometry;
  readonly cabinSmokeGeo: THREE.BufferGeometry;
}

/**
 * Builds and caches all shared low-poly 3D procedural geometries under GraphicsTracker.
 */
export function createProceduralMeshAssets(gfx: GraphicsUtils): ProceduralMeshAssets {
  const rockModels = createRockModelAssets(gfx);
  const presentStdGeo = buildPresentGeometry(
    ['#e63946', '#ffd166', '#ffffff'],
    false,
    'PresentStandardGeo',
  );
  const presentGoldGeo = buildPresentGeometry(
    ['#ffb703', '#ffffff', '#fb8500'],
    true,
    'PresentGoldenGeo',
  );

  const cabinSmokeGeo = buildChimneySmokeQuadGeometry('DeliveryCabinSmokeGeo');

  const allGeos = [
    presentStdGeo,
    presentGoldGeo,
    cabinSmokeGeo,
  ];
  for (const g of allGeos) {
    gfx.markAsCache(g, g.name);
  }

  return {
    rockModels,
    presentStdGeo,
    presentGoldGeo,
    cabinSmokeGeo,
  };
}
