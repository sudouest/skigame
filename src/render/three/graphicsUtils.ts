import * as THREE from 'three';
import {
  GraphicsTracker,
  RenderableObject3D,
  isRenderableObject3D,
} from './graphicsTracker';

export type CacheableTarget =
  | THREE.BufferGeometry
  | THREE.Material
  | THREE.Texture
  | THREE.Object3D;

const _attrRangeCache = new WeakMap<THREE.BufferAttribute, { start: number; count: number }>();

/**
 * Schedules a single contiguous `[start, start + count)` GPU upload range on `attr`
 * without per-frame heap allocations (reusing one cached range object instead of
 * `three@0.181.0`'s allocating `addUpdateRange()`). No-op when `count <= 0`.
 */
export function markAttributeUploadRange(
  attr: THREE.BufferAttribute,
  start: number,
  count: number,
): void {
  if (count <= 0) return;
  let nextStart = start;
  let nextEnd = start + count;
  if (nextStart > 0 && attr.updateRanges.length > 0) {
    const existing = attr.updateRanges[0]!;
    if (existing.count !== 0) {
      const prevEnd = existing.count < 0 ? attr.array.length : existing.start + existing.count;
      if (existing.start < nextStart) nextStart = existing.start;
      if (prevEnd > nextEnd) nextEnd = prevEnd;
    }
  }
  let range = _attrRangeCache.get(attr);
  if (!range) {
    range = { start: nextStart, count: nextEnd - nextStart };
    _attrRangeCache.set(attr, range);
  } else {
    range.start = nextStart;
    range.count = nextEnd - nextStart;
  }
  attr.updateRanges.length = 0;
  attr.updateRanges.push(range);
  attr.needsUpdate = true;
}

/** Zero-alloc 32-bit FNV-1a string hash for dirty-tracking content IDs. */
export function hashStringU32(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Shares base geometry index & vertex attributes onto a new cached `BufferGeometry`
 * and attaches caller-provided per-instance attributes (zero vertex buffer duplication).
 */
export function createInstancedGeometryWithAttrs(
  gfx: GraphicsUtils,
  baseGeo: THREE.BufferGeometry,
  label: string,
  extraAttrs: ReadonlyArray<readonly [string, THREE.InstancedBufferAttribute]>,
  baseAttrNames: readonly string[] = ['position', 'normal', 'uv'],
): THREE.BufferGeometry {
  const instGeo = new THREE.BufferGeometry();
  instGeo.name = label;
  instGeo.index = baseGeo.index;
  for (let i = 0; i < baseAttrNames.length; i++) {
    const name = baseAttrNames[i]!;
    const attr = baseGeo.attributes[name];
    if (attr) instGeo.setAttribute(name, attr);
  }
  for (let i = 0; i < extraAttrs.length; i++) {
    const [name, attr] = extraAttrs[i]!;
    attr.setUsage(THREE.DynamicDrawUsage);
    instGeo.setAttribute(name, attr);
  }
  gfx.markAsCache(instGeo, label);
  return instGeo;
}

/**
 * Mandatory factory & lifecycle wrapper for Three.js objects and GPU resources.
 * Ensures every Mesh, InstancedMesh, Line, Points, Geometry, Material, and Texture
 * is tracked and reference-counted through GraphicsTracker.
 */
export class GraphicsUtils {
  readonly tracker: GraphicsTracker;

  constructor(tracker: GraphicsTracker) {
    this.tracker = tracker;
  }

  createMesh<
    TGeometry extends THREE.BufferGeometry = THREE.BufferGeometry,
    TMaterial extends THREE.Material | THREE.Material[] = THREE.Material | THREE.Material[],
  >(
    geometry: TGeometry,
    material: TMaterial,
    label = 'Mesh',
  ): THREE.Mesh<TGeometry, TMaterial> {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = label;
    this.tracker.registerObject(mesh, label);
    return mesh;
  }

  createInstancedMesh<
    TGeometry extends THREE.BufferGeometry = THREE.BufferGeometry,
    TMaterial extends THREE.Material | THREE.Material[] = THREE.Material | THREE.Material[],
  >(
    geometry: TGeometry,
    material: TMaterial,
    count: number,
    label = 'InstancedMesh',
  ): THREE.InstancedMesh<TGeometry, TMaterial> {
    const instanced = new THREE.InstancedMesh(geometry, material, count);
    instanced.name = label;
    instanced.frustumCulled = false;
    this.tracker.registerObject(instanced, label);
    return instanced;
  }

  createLine<
    TGeometry extends THREE.BufferGeometry = THREE.BufferGeometry,
    TMaterial extends THREE.Material | THREE.Material[] = THREE.Material | THREE.Material[],
  >(
    geometry: TGeometry,
    material: TMaterial,
    label = 'Line',
    segments = false,
  ): THREE.Line<TGeometry, TMaterial> {
    const line = segments
      ? new THREE.LineSegments(geometry, material)
      : new THREE.Line(geometry, material);
    line.name = label;
    this.tracker.registerObject(line, label);
    return line;
  }

  createPoints<
    TGeometry extends THREE.BufferGeometry = THREE.BufferGeometry,
    TMaterial extends THREE.Material | THREE.Material[] = THREE.Material | THREE.Material[],
  >(
    geometry: TGeometry,
    material: TMaterial,
    label = 'Points',
  ): THREE.Points<TGeometry, TMaterial> {
    const points = new THREE.Points(geometry, material);
    points.name = label;
    this.tracker.registerObject(points, label);
    return points;
  }

  registerObject<T extends THREE.Object3D>(object: T, label?: string): T {
    this.tracker.registerObject(object, label);
    return object;
  }

  registerGeometry<T extends THREE.BufferGeometry>(geometry: T, label?: string): T {
    this.tracker.acquireGeometry(geometry, label);
    return geometry;
  }

  registerMaterial<T extends THREE.Material>(material: T, label?: string): T {
    this.tracker.acquireMaterial(material, label);
    return material;
  }

  registerTexture<T extends THREE.Texture>(texture: T, label?: string): T {
    this.tracker.acquireTexture(texture, label);
    return texture;
  }

  /**
   * Clones an Object3D hierarchy without cloning GPU geometries or materials,
   * registering all newly created renderable nodes with GraphicsTracker.
   */
  cloneObject<T extends THREE.Object3D>(source: T, label?: string): T {
    const clone = this.cloneNodeRecursive(source, label);
    return clone as T;
  }

  assignMaterial(
    object: RenderableObject3D,
    material: THREE.Material | THREE.Material[],
  ): void {
    this.tracker.assignMaterial(object, material);
  }

  assignGeometry(object: RenderableObject3D, geometry: THREE.BufferGeometry): void {
    this.tracker.assignGeometry(object, geometry);
  }

  syncCustomMaterials(object: THREE.Object3D): void {
    this.tracker.syncCustomMaterials(object);
  }

  markAsCache<T extends CacheableTarget>(target: T, label?: string): T {
    if ((target as THREE.BufferGeometry).isBufferGeometry) {
      this.tracker.markGeometryAsCache(target as THREE.BufferGeometry, label);
      return target;
    }
    if ((target as THREE.Material).isMaterial) {
      this.tracker.markMaterialAsCache(target as THREE.Material, label);
      return target;
    }
    if ((target as THREE.Texture).isTexture) {
      this.tracker.markTextureAsCache(target as THREE.Texture, label);
      return target;
    }
    this.tracker.markObjectAsCache(target as THREE.Object3D, label);
    return target;
  }

  disposeObject(object: THREE.Object3D): void {
    this.tracker.disposeObject(object);
  }

  private cloneNodeRecursive(source: THREE.Object3D, labelOverride?: string): THREE.Object3D {
    const nodeLabel = labelOverride ?? (source.name || source.type);
    let cloned: THREE.Object3D;

    if ((source as THREE.InstancedMesh).isInstancedMesh) {
      const srcInst = source as THREE.InstancedMesh;
      const maxCount = srcInst.instanceMatrix.count;
      const inst = this.createInstancedMesh(srcInst.geometry, srcInst.material, maxCount, nodeLabel);
      inst.count = srcInst.count;
      inst.instanceMatrix.copy(srcInst.instanceMatrix);
      inst.instanceMatrix.needsUpdate = true;
      if (srcInst.instanceColor) {
        const srcArr = srcInst.instanceColor.array;
        const copiedArr =
          'slice' in srcArr && typeof srcArr.slice === 'function'
            ? srcArr.slice()
            : new Float32Array(srcArr);
        inst.instanceColor = new THREE.InstancedBufferAttribute(
          copiedArr,
          srcInst.instanceColor.itemSize,
          srcInst.instanceColor.normalized,
        );
      }
      if (srcInst.customDepthMaterial) inst.customDepthMaterial = srcInst.customDepthMaterial;
      if (srcInst.customDistanceMaterial) {
        inst.customDistanceMaterial = srcInst.customDistanceMaterial;
      }
      if (srcInst.customDepthMaterial || srcInst.customDistanceMaterial) {
        this.tracker.syncCustomMaterials(inst);
      }
      cloned = inst;
    } else if ((source as THREE.Mesh).isMesh) {
      const srcMesh = source as THREE.Mesh;
      const clonedMesh = this.createMesh(srcMesh.geometry, srcMesh.material, nodeLabel);
      if (srcMesh.customDepthMaterial) clonedMesh.customDepthMaterial = srcMesh.customDepthMaterial;
      if (srcMesh.customDistanceMaterial) {
        clonedMesh.customDistanceMaterial = srcMesh.customDistanceMaterial;
      }
      if (srcMesh.customDepthMaterial || srcMesh.customDistanceMaterial) {
        this.tracker.syncCustomMaterials(clonedMesh);
      }
      cloned = clonedMesh;
    } else if ((source as THREE.LineSegments).isLineSegments) {
      const srcLine = source as THREE.LineSegments;
      cloned = this.createLine(srcLine.geometry, srcLine.material, nodeLabel, true);
    } else if ((source as THREE.Line).isLine) {
      const srcLine = source as THREE.Line;
      cloned = this.createLine(srcLine.geometry, srcLine.material, nodeLabel, false);
    } else if ((source as THREE.Points).isPoints) {
      const srcPts = source as THREE.Points;
      cloned = this.createPoints(srcPts.geometry, srcPts.material, nodeLabel);
    } else {
      cloned = new THREE.Group();
      cloned.name = nodeLabel;
    }

    cloned.position.copy(source.position);
    cloned.rotation.copy(source.rotation);
    cloned.scale.copy(source.scale);
    cloned.visible = source.visible;
    cloned.castShadow = source.castShadow;
    cloned.receiveShadow = source.receiveShadow;
    cloned.renderOrder = source.renderOrder;
    cloned.userData = { ...source.userData };
    cloned.frustumCulled = isRenderableObject3D(cloned) && (cloned as THREE.InstancedMesh).isInstancedMesh
      ? false
      : source.frustumCulled;

    for (let i = 0; i < source.children.length; i++) {
      const child = source.children[i];
      if (!child) continue;
      cloned.add(this.cloneNodeRecursive(child));
    }

    return cloned;
  }
}
