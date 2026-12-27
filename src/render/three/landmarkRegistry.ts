import * as THREE from 'three';
import type { GraphicsUtils } from './graphicsUtils';
import type {
  ChimneyEmitterAnchor,
  LandmarkInstanceHandle,
  LandmarkModelDef,
} from './landmarkTypes';
import type { ProceduralMeshAssets } from './meshFactory';
import { createChapterGateLandmarkDef } from './models/chapterGateModel';
import { createFolkAFrameLandmarkDef } from './models/folkAFrameModel';
import { createFolkCabinLandmarkDef } from './models/folkCabinModel';
import { createLanternPostLandmarkDefs } from './models/lanternPostModel';
import { createTrailGateLandmarkDef } from './models/trailGateModel';
import { createVillageChurchLandmarkDef } from './models/villageChurchModel';
import { createVillageCottageLandmarkDef } from './models/villageCottageModel';
import { createVillageGrandChaletLandmarkDef } from './models/villageGrandChaletModel';
import { createVillagePropsLandmarkDefs } from './models/villagePropsModel';
import { createVillageTimberHouseLandmarkDef } from './models/villageTimberHouseModel';
import type { SharedToonMaterials } from './toonMaterials';

export type { ChimneyEmitterAnchor, LandmarkInstanceHandle, LandmarkModelDef };

/**
 * Dependency-injected registry mapping landmark visual signatures (e.g. `forkArch`,
 * `proc:cabin:folk_log`, `proc:cabin:folk_aframe`, `mesh:<id>`) to pool descriptors
 * and chimney smoke emitters.
 */
export class LandmarkModelRegistry {
  private readonly defs = new Map<string, LandmarkModelDef>();
  private readonly aliases = new Map<string, string>();

  register(def: LandmarkModelDef): this {
    this.defs.set(def.id, def);
    return this;
  }

  alias(fromId: string, toId: string): this {
    this.aliases.set(fromId, toId);
    return this;
  }

  resolve(id: string): LandmarkModelDef | undefined {
    const direct = this.defs.get(id);
    if (direct) return direct;
    const targetId = this.aliases.get(id);
    return targetId !== undefined ? this.defs.get(targetId) : undefined;
  }

  getDefs(): readonly LandmarkModelDef[] {
    return Array.from(this.defs.values());
  }
}

/**
 * Builds the default landmark model registry populated with fork arches, single & double
 * hanging wooden lantern posts, the Folk Log Cabin, and the Folk A-Frame Chalet.
 */
export function createDefaultLandmarkRegistry(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  _meshAssets: ProceduralMeshAssets,
  outlineMaterial?: THREE.Material,
): LandmarkModelRegistry {
  const registry = new LandmarkModelRegistry();

  registry.register(createTrailGateLandmarkDef(gfx, materials, outlineMaterial));
  registry.register(createChapterGateLandmarkDef(gfx, materials, outlineMaterial));

  const lanternDefs = createLanternPostLandmarkDefs(gfx, materials, outlineMaterial);
  registry.register(lanternDefs.single);
  registry.register(lanternDefs.double);
  registry.register(lanternDefs.trailhead);
  registry.alias('proc:lantern', 'proc:lantern:single');
  registry.alias('proc:arch:lantern_arch', 'proc:lantern:double');
  registry.alias('proc:arch', 'proc:lantern:double');

  registry.register(createFolkCabinLandmarkDef(gfx, materials, outlineMaterial));
  registry.register(createFolkAFrameLandmarkDef(gfx, materials, outlineMaterial));
  registry.register(createVillageCottageLandmarkDef(gfx, materials, outlineMaterial));
  registry.register(createVillageTimberHouseLandmarkDef(gfx, materials, outlineMaterial));
  registry.register(createVillageGrandChaletLandmarkDef(gfx, materials, outlineMaterial));
  registry.register(createVillageChurchLandmarkDef(gfx, materials, outlineMaterial));
  registry.alias('proc:cabin', 'proc:cabin:folk_log');

  const villageProps = createVillagePropsLandmarkDefs(gfx, materials, outlineMaterial);
  registry.register(villageProps.festivePine);
  registry.register(villageProps.mailbox);
  registry.register(villageProps.firewoodPile);

  return registry;
}
