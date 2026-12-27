import * as THREE from 'three';
import type { GoalVillageRailPolyline } from '../../content/goalVillage';
import {
  createSpineFrameOut,
  type ReadonlySimState,
  type TerrainFieldView,
  type TerrainSegmentView,
  type TrailWindowView,
} from '../../sim/contracts';
import { markAttributeUploadRange, type GraphicsUtils } from './graphicsUtils';
import {
  createVillageFenceAssets,
  VILLAGE_FENCE_SINGLE_BAY_LENGTH_M,
} from './models/villageFenceModel';
import type { SharedToonMaterials } from './toonMaterials';

const MAX_RAIL_SEGMENTS = 128;

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _scale = new THREE.Vector3();
const _frameA = createSpineFrameOut();
const _frameB = createSpineFrameOut();

function findGoalVillageSegment(trailWindow: TrailWindowView): TerrainSegmentView | null {
  if (trailWindow.curr.isGoalStage && trailWindow.curr.goalVillageLayout) {
    return trailWindow.curr;
  }
  if (trailWindow.nextLeft?.isGoalStage && trailWindow.nextLeft.goalVillageLayout) {
    return trailWindow.nextLeft;
  }
  if (trailWindow.prev?.isGoalStage && trailWindow.prev.goalVillageLayout) {
    return trailWindow.prev;
  }
  return null;
}

/**
 * Renders both organic curved Catmull-Rom Alpine Village railing polylines using just
 * 2 draw calls (1 body + 1 outline `InstancedMesh`, `frustumCulled = false`), hugging the
 * rolling `MountainField` surface seamlessly across all Chapters 1-12.
 * Zero draw calls outside Alpine Village Goal Stages; zero per-frame heap allocations.
 */
export class GoalVillageRailings {
  readonly rootGroup: THREE.Group;
  readonly bodyMesh: THREE.InstancedMesh;
  readonly outlineMesh: THREE.InstancedMesh;

  private activeCount = 0;
  private lastWorldGen = -1;
  private lastRebaseCount = -1;
  private lastFieldRev = -1;
  private lastFieldRef: TerrainFieldView | undefined = undefined;
  private lastGoalSegId = -1;
  private lastGoalSegSeed = -1;

  constructor(
    gfx: GraphicsUtils,
    materials: SharedToonMaterials,
    outlineMaterial: THREE.Material,
  ) {
    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'GoalVillageRailingsRoot';

    const assets = createVillageFenceAssets(gfx, materials);

    this.bodyMesh = gfx.createInstancedMesh(
      assets.singleBayGeo,
      assets.material,
      MAX_RAIL_SEGMENTS,
      'GoalVillageRailings_Body',
    );
    this.bodyMesh.frustumCulled = false;
    this.bodyMesh.castShadow = true;
    this.bodyMesh.receiveShadow = false;
    this.bodyMesh.count = 0;

    this.outlineMesh = gfx.createInstancedMesh(
      assets.singleBayGeo,
      outlineMaterial,
      MAX_RAIL_SEGMENTS,
      'GoalVillageRailings_Outline',
    );
    this.outlineMesh.frustumCulled = false;
    this.outlineMesh.castShadow = false;
    this.outlineMesh.receiveShadow = false;
    this.outlineMesh.count = 0;

    this.rootGroup.add(this.bodyMesh, this.outlineMesh);
  }

  get activeSegmentCount(): number {
    return this.activeCount;
  }

  reset(): void {
    this.activeCount = 0;
    this.bodyMesh.count = 0;
    this.outlineMesh.count = 0;
    this.lastWorldGen = -1;
    this.lastRebaseCount = -1;
    this.lastFieldRev = -1;
    this.lastFieldRef = undefined;
    this.lastGoalSegId = -1;
    this.lastGoalSegSeed = -1;
  }

  sync(simState: ReadonlySimState): void {
    const goalSeg = findGoalVillageSegment(simState.trailWindow);
    const goalSegId = goalSeg ? goalSeg.id : -1;
    const goalSegSeed = goalSeg ? goalSeg.seed : -1;
    const field = simState.mountainField;
    const fieldRev = field ? field.fieldRevision : -1;

    if (
      simState.worldGeneration === this.lastWorldGen &&
      simState.rebase.rebaseCount === this.lastRebaseCount &&
      fieldRev === this.lastFieldRev &&
      field === this.lastFieldRef &&
      goalSegId === this.lastGoalSegId &&
      goalSegSeed === this.lastGoalSegSeed
    ) {
      return;
    }

    this.lastWorldGen = simState.worldGeneration;
    this.lastRebaseCount = simState.rebase.rebaseCount;
    this.lastFieldRev = fieldRev;
    this.lastFieldRef = field;
    this.lastGoalSegId = goalSegId;
    this.lastGoalSegSeed = goalSegSeed;

    const layout = goalSeg?.goalVillageLayout ?? null;
    if (!goalSeg || !layout) {
      this.activeCount = 0;
      this.bodyMesh.count = 0;
      this.outlineMesh.count = 0;
      return;
    }

    let out = 0;
    out = this.packPolyline(layout.leftRail, goalSeg, field, out);
    out = this.packPolyline(layout.rightRail, goalSeg, field, out);

    this.activeCount = out;
    this.bodyMesh.count = out;
    this.outlineMesh.count = out;
    if (out > 0) {
      markAttributeUploadRange(this.bodyMesh.instanceMatrix, 0, out * 16);
      markAttributeUploadRange(this.outlineMesh.instanceMatrix, 0, out * 16);
    }
  }

  private packPolyline(
    rail: GoalVillageRailPolyline,
    goalSeg: TerrainSegmentView,
    field: TerrainFieldView | undefined,
    startOut: number,
  ): number {
    let out = startOut;
    const segCount = Math.max(0, rail.s.length - 1);
    for (let i = 0; i < segCount && out < MAX_RAIL_SEGMENTS; i++) {
      const s0 = rail.s[i]!;
      const x0 = rail.x[i]!;
      const s1 = rail.s[i + 1]!;
      const x1 = rail.x[i + 1]!;

      goalSeg.sampleSpineFrame(s0, _frameA);
      goalSeg.sampleSpineFrame(s1, _frameB);

      const p0x = _frameA.posX + x0 * _frameA.rightX;
      const p0z = _frameA.posZ + x0 * _frameA.rightZ;
      const p0y = field ? field.evaluateHeight(p0x, p0z) : _frameA.posY;

      const p1x = _frameB.posX + x1 * _frameB.rightX;
      const p1z = _frameB.posZ + x1 * _frameB.rightZ;
      const p1y = field ? field.evaluateHeight(p1x, p1z) : _frameB.posY;

      const dx = p1x - p0x;
      const dy = p1y - p0y;
      const dz = p1z - p0z;
      const horizLen = Math.hypot(dx, dz);
      const len3D = Math.hypot(dx, dy, dz);
      if (len3D < 0.05) continue;

      // Under YXZ, local -Z aligns onto +(P1 - P0), placing the inset +halfBay post at P0
      // and the sturdy -halfBay post at P1 so chained joints pair 1 sturdy + 1 inset post.
      const yaw = Math.atan2(-dx, -dz);
      const pitch = Math.atan2(dy, Math.max(1e-4, horizLen));

      _pos.set((p0x + p1x) * 0.5, (p0y + p1y) * 0.5, (p0z + p1z) * 0.5);
      _euler.set(pitch, yaw, 0, 'YXZ');
      _quat.setFromEuler(_euler);
      _scale.set(1, 1, len3D / VILLAGE_FENCE_SINGLE_BAY_LENGTH_M);
      _mat4.compose(_pos, _quat, _scale);

      this.bodyMesh.setMatrixAt(out, _mat4);
      this.outlineMesh.setMatrixAt(out, _mat4);
      out++;
    }
    return out;
  }
}
