import {
  DEFAULT_SCENERY_STREAM_BUDGET_MS,
  packSceneryCellKey,
  SCENERY_CELL_SIZE_M,
  SceneryCellStore,
  type HeadlessSceneryItem,
  type SceneryFieldView,
  type TerrainFieldView,
  type TrailWindowView,
} from '../../sim/contracts';
import { type RockArchetype } from './models/rockModels';
import { speciesToBillboardFrame } from './scenerySelector';
import type { BillboardFrameName } from './spriteAtlas';

export {
  DEFAULT_SCENERY_STREAM_BUDGET_MS,
  packSceneryCellKey,
  SCENERY_CELL_SIZE_M,
};

export interface TileSceneryItem {
  kind: 'billboard' | 'rock';
  localX: number;
  localY: number;
  localZ: number;
  width: number;
  height: number;
  frame: BillboardFrameName;
  flipX: boolean;
  rockArchetype: RockArchetype;
  rockSnowy: boolean;
  yawRad: number;
  normalX: number;
  normalY: number;
  normalZ: number;
}

export interface SceneryProvider {
  readonly sceneryRevision: number;
  forEachActiveScenery(
    visitor: (
      originX: number,
      originY: number,
      originZ: number,
      item: TileSceneryItem,
    ) => boolean | void,
  ): void;
}

export interface SceneryCellStreamerOptions {
  readonly nowMs?: () => number;
  readonly halfExtentCells?: number;
}

/**
 * Thin zero-allocation render presenter over a headless `SceneryFieldView`.
 * When attached to `SkiSimulation`'s shared `SceneryCellStore`, visuals and off-piste
 * collisions read the exact same deterministic cell cache (each cell generated once).
 */
export class SceneryCellStreamer implements SceneryProvider {
  private readonly ownedStore: SceneryCellStore;
  private activeStore: SceneryFieldView;
  private lastInnerRev = -1;
  private exposedRevision = 0;
  private readonly nowMs?: () => number;
  private readonly itemScratch: TileSceneryItem = {
    kind: 'billboard',
    localX: 0,
    localY: 0,
    localZ: 0,
    width: 4,
    height: 6,
    frame: 'pine_green',
    flipX: false,
    rockArchetype: 'large_boulder',
    rockSnowy: false,
    yawRad: 0,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
  };
  private activeVisitor:
    | ((
        originX: number,
        originY: number,
        originZ: number,
        item: TileSceneryItem,
      ) => boolean | void)
    | null = null;
  private readonly visitProjectedItem = (
    originX: number,
    originY: number,
    originZ: number,
    item: Readonly<HeadlessSceneryItem>,
  ): boolean | void => {
    const visitor = this.activeVisitor;
    if (!visitor) return false;
    const out = this.itemScratch;
    out.localX = item.localX;
    out.localY = item.localY;
    out.localZ = item.localZ;
    out.width = item.width;
    out.height = item.height;
    out.frame = speciesToBillboardFrame(item.species, item.variantRoll);
    out.flipX = item.flipX;
    out.yawRad = item.yawRad;
    out.normalX = item.normalX;
    out.normalY = item.normalY;
    out.normalZ = item.normalZ;

    if (item.species === 'alpine_rock' || item.species === 'rock_crag') {
      out.kind = 'rock';
      out.rockArchetype = item.rockArchetype;
      out.rockSnowy = item.rockSnowy;
    } else {
      out.kind = 'billboard';
      out.rockArchetype = 'large_boulder';
      out.rockSnowy = false;
    }

    return visitor(originX, originY, originZ, out);
  };

  constructor(options: SceneryCellStreamerOptions = {}) {
    this.nowMs = options.nowMs;
    this.ownedStore = new SceneryCellStore({
      nowMs: options.nowMs,
      halfExtentCells: options.halfExtentCells,
      managedBySimulation: false,
    });
    this.activeStore = this.ownedStore;
    this.lastInnerRev = this.ownedStore.sceneryRevision;
  }

  get sceneryRevision(): number {
    const inner = this.activeStore.sceneryRevision;
    if (inner !== this.lastInnerRev) {
      this.lastInnerRev = inner;
      this.exposedRevision++;
    }
    return this.exposedRevision;
  }

  get activeCellCount(): number {
    return this.activeStore.activeCellCount;
  }

  get queuedCellCount(): number {
    return this.activeStore.queuedCellCount;
  }

  attachStore(store: SceneryFieldView): void {
    if (this.activeStore === store) return;
    this.activeStore = store;
    this.lastInnerRev = store.sceneryRevision;
    this.exposedRevision++;
  }

  detachAndClearOwned(): void {
    this.ownedStore.clearAll();
    if (this.activeStore !== this.ownedStore) {
      this.activeStore = this.ownedStore;
    }
    this.lastInnerRev = this.ownedStore.sceneryRevision;
    this.exposedRevision++;
  }

  invalidateForFieldChange(terrainField: TerrainFieldView): void {
    this.activeStore.invalidateForFieldChange(terrainField);
  }

  step(
    trailWindow: TrailWindowView,
    terrainField: TerrainFieldView,
    focusX: number,
    focusZ: number,
    camFwdX = 0,
    camFwdZ = -1,
    budgetMs = DEFAULT_SCENERY_STREAM_BUDGET_MS,
  ): void {
    this.activeStore.streamVisualCells(
      trailWindow,
      terrainField,
      focusX,
      focusZ,
      camFwdX,
      camFwdZ,
      budgetMs,
      this.nowMs,
    );
  }

  handleWorldRebased(deltaX: number, deltaY: number, deltaZ: number): void {
    if (!this.activeStore.managedBySimulation) {
      this.activeStore.handleWorldRebased(deltaX, deltaY, deltaZ);
    }
  }

  clearAll(): void {
    if (!this.activeStore.managedBySimulation) {
      this.activeStore.clearAll();
    }
  }

  forEachActiveScenery(
    visitor: (
      originX: number,
      originY: number,
      originZ: number,
      item: TileSceneryItem,
    ) => boolean | void,
  ): void {
    this.activeVisitor = visitor;
    try {
      this.activeStore.forEachActiveVisualItem(this.visitProjectedItem);
    } finally {
      this.activeVisitor = null;
    }
  }
}
