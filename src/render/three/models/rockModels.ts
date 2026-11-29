import * as THREE from 'three';
import type { StageRockStyle } from '../../../content/types';
import { clamp } from '../../../core/math';
import type { GraphicsUtils } from '../graphicsUtils';
import { computeSmoothNormals } from '../smoothNormals';

export type RockArchetype =
  | 'spiky_shard'
  | 'shard_cluster'
  | 'low_shards'
  | 'large_boulder'
  | 'rounded_stones'
  | 'conical_cluster'
  | 'flat_ledge';

export const ROCK_ARCHETYPES: readonly RockArchetype[] = [
  'spiky_shard',
  'shard_cluster',
  'low_shards',
  'large_boulder',
  'rounded_stones',
  'conical_cluster',
  'flat_ledge',
];

export interface RockArchetypeMetrics {
  readonly canonicalRadius: number;
  readonly canonicalHeight: number;
  readonly baseDepth: number;
  readonly slopeTiltFactor: number;
}

export const ROCK_ARCHETYPE_METRICS: Readonly<Record<RockArchetype, RockArchetypeMetrics>> = {
  spiky_shard: {
    canonicalRadius: 1.0,
    canonicalHeight: 2.85,
    baseDepth: 0.34,
    slopeTiltFactor: 0.22,
  },
  shard_cluster: {
    canonicalRadius: 1.0,
    canonicalHeight: 2.0,
    baseDepth: 0.32,
    slopeTiltFactor: 0.25,
  },
  low_shards: {
    canonicalRadius: 1.0,
    canonicalHeight: 0.72,
    baseDepth: 0.28,
    slopeTiltFactor: 0.45,
  },
  large_boulder: {
    canonicalRadius: 1.0,
    canonicalHeight: 1.48,
    baseDepth: 0.28,
    slopeTiltFactor: 0.42,
  },
  rounded_stones: {
    canonicalRadius: 1.0,
    canonicalHeight: 0.86,
    baseDepth: 0.24,
    slopeTiltFactor: 0.55,
  },
  conical_cluster: {
    canonicalRadius: 1.0,
    canonicalHeight: 1.85,
    baseDepth: 0.3,
    slopeTiltFactor: 0.32,
  },
  flat_ledge: {
    canonicalRadius: 1.0,
    canonicalHeight: 0.56,
    baseDepth: 0.24,
    slopeTiltFactor: 0.6,
  },
};

export interface RockVariantGeometries {
  readonly bare: THREE.BufferGeometry;
  readonly snowy: THREE.BufferGeometry;
}

export interface RockModelAssets {
  readonly variants: Readonly<Record<RockArchetype, RockVariantGeometries>>;
}

export const BOULDER_ROCK_ARCHETYPES: readonly RockArchetype[] = [
  'large_boulder',
  'rounded_stones',
  'conical_cluster',
  'flat_ledge',
];

export const SPIKY_ROCK_ARCHETYPES: readonly RockArchetype[] = [
  'spiky_shard',
  'shard_cluster',
  'low_shards',
];

export const SMALL_BOULDER_ARCHETYPES: readonly RockArchetype[] = [
  'rounded_stones',
  'flat_ledge',
];

export const LARGE_BOULDER_ARCHETYPES: readonly RockArchetype[] = [
  'large_boulder',
  'conical_cluster',
];

export const SMALL_SPIKY_ARCHETYPES: readonly RockArchetype[] = ['low_shards'];

export const LARGE_SPIKY_ARCHETYPES: readonly RockArchetype[] = [
  'spiky_shard',
  'shard_cluster',
];

export const ALPINE_BOULDER_ARCHETYPES: readonly RockArchetype[] = [
  'large_boulder',
  'rounded_stones',
  'flat_ledge',
  'conical_cluster',
];

export const CRAG_BOULDER_ARCHETYPES: readonly RockArchetype[] = [
  'conical_cluster',
  'large_boulder',
];

export const ALPINE_SPIKY_ARCHETYPES: readonly RockArchetype[] = [
  'shard_cluster',
  'low_shards',
  'spiky_shard',
];

export const CRAG_SPIKY_ARCHETYPES: readonly RockArchetype[] = [
  'spiky_shard',
  'shard_cluster',
];

/**
 * Selects a rock archetype deterministically for on-piste hazard defs (`boulder_small`, `boulder_large`),
 * kept strictly separated between boulder pistes (green/blue) and spiky pistes (black diamond).
 */
export function pickHazardRockArchetype(
  defId: string,
  hashU32: number,
  rockStyle: StageRockStyle = 'boulder',
): RockArchetype {
  const isSmall = defId === 'boulder_small';
  const pool =
    rockStyle === 'spiky'
      ? isSmall
        ? SMALL_SPIKY_ARCHETYPES
        : LARGE_SPIKY_ARCHETYPES
      : isSmall
        ? SMALL_BOULDER_ARCHETYPES
        : LARGE_BOULDER_ARCHETYPES;
  const idx = (hashU32 >>> 0) % pool.length;
  return pool[idx]!;
}

/**
 * Selects an off-piste rock archetype deterministically from scenery species, `[0, 1)` roll,
 * and stage rock style (`boulder` vs `spiky`).
 */
export function pickOffPisteRockArchetype(
  species: 'alpine_rock' | 'rock_crag',
  roll01: number,
  rockStyle: StageRockStyle = 'boulder',
): RockArchetype {
  const isCrag = species === 'rock_crag';
  const pool =
    rockStyle === 'spiky'
      ? isCrag
        ? CRAG_SPIKY_ARCHETYPES
        : ALPINE_SPIKY_ARCHETYPES
      : isCrag
        ? CRAG_BOULDER_ARCHETYPES
        : ALPINE_BOULDER_ARCHETYPES;
  const safeRoll = Number.isFinite(roll01) ? clamp(roll01, 0, 0.999999) : 0;
  const idx = Math.floor(safeRoll * pool.length);
  return pool[idx]!;
}

/**
 * Computes snow-cap probability for on-piste rock hazards based on stage `frostedPineChance`.
 */
export function computeOnPisteRockSnowChance(frostedPineChance: number): number {
  const safeFrosted = Number.isFinite(frostedPineChance) ? clamp(frostedPineChance, 0, 1) : 0.2;
  return clamp(0.25 + safeFrosted * 0.4, 0.25, 0.65);
}

/**
 * Computes snow-cap probability for off-piste scenery rocks from stage frostiness and local slope flatness.
 */
export function computeOffPisteRockSnowChance(frostedPineChance: number, normalY: number): number {
  const safeFrosted = Number.isFinite(frostedPineChance) ? clamp(frostedPineChance, 0, 1) : 0.2;
  const safeNormalY = Number.isFinite(normalY) ? clamp(normalY, 0, 1) : 0.85;
  return clamp(0.4 + safeFrosted * 0.42 + (safeNormalY - 0.82) * 0.6, 0.3, 0.88);
}

/**
 * Computes aspect-preserving 3D instance scale for an on-piste hazard rock matching its collider envelope.
 */
export function computeHazardRockScale(
  archetype: RockArchetype,
  radius: number,
  height: number,
  shrink: number,
  out: THREE.Vector3,
): void {
  const metrics = ROCK_ARCHETYPE_METRICS[archetype];
  const safeRadius = Number.isFinite(radius) && radius > 0 ? radius : 1.0;
  const safeHeight =
    Number.isFinite(height) && height > 0 ? height : metrics.canonicalHeight;
  const safeShrink = Number.isFinite(shrink) && shrink > 0 ? shrink : 1.0;

  const scaleXZ = (safeRadius / metrics.canonicalRadius) * safeShrink;
  // Reserve headroom for the snow pillow crown on low rounded cobbles so snowy boulder_small clears 0.72m jump height.
  const effectiveHeight =
    archetype === 'rounded_stones' ? metrics.canonicalHeight + 0.04 : metrics.canonicalHeight;
  const idealScaleY = (safeHeight / effectiveHeight) * safeShrink;
  const scaleY = clamp(idealScaleY, scaleXZ * 0.85, scaleXZ * 1.15);
  out.set(scaleXZ, scaleY, scaleXZ);
}

/**
 * Computes aspect-preserving 3D instance scale for an off-piste scenery rock from rule dimensions.
 */
export function computeOffPisteRockScale(
  archetype: RockArchetype,
  width: number,
  height: number,
  out: THREE.Vector3,
): void {
  const metrics = ROCK_ARCHETYPE_METRICS[archetype];
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 2.0;
  const safeHeight =
    Number.isFinite(height) && height > 0 ? height : metrics.canonicalHeight;

  const scaleXZ = (safeWidth * 0.5) / metrics.canonicalRadius;
  const idealScaleY = safeHeight / metrics.canonicalHeight;
  const scaleY = clamp(idealScaleY, scaleXZ * 0.85, scaleXZ * 1.18);
  out.set(scaleXZ, scaleY, scaleXZ);
}

type Vec3Tuple = readonly [number, number, number];
type TriangleKind = 'rock' | 'snow';

interface PendingTriangle {
  readonly a: Vec3Tuple;
  readonly b: Vec3Tuple;
  readonly c: Vec3Tuple;
  readonly kind: TriangleKind;
  readonly shadeBias: number;
}

const SUN_DIR_X = 0.44;
const SUN_DIR_Y = 0.78;
const SUN_DIR_Z = 0.44;

const ROCK_BASE_SHADOW = new THREE.Color('#4b5059');
const ROCK_DARK_MID = new THREE.Color('#5d636e');
const ROCK_MID = new THREE.Color('#747b87');
const ROCK_LIT_MID = new THREE.Color('#8c93a0');
const ROCK_HIGHLIGHT = new THREE.Color('#9fa7b4');

const SNOW_SHADE = new THREE.Color('#c8dcf2');
const SNOW_MID = new THREE.Color('#e3eef9');
const SNOW_BRIGHT = new THREE.Color('#f4f8ff');

const _shadeColor = new THREE.Color();

function faceHash01(ax: number, ay: number, az: number, bx: number, cy: number): number {
  const v =
    Math.sin(ax * 12.9898 + ay * 78.233 + az * 37.719 + bx * 53.17 + cy * 19.43) * 43758.5453;
  return v - Math.floor(v);
}

function shadeRockColor(
  nx: number,
  ny: number,
  nz: number,
  centerY: number,
  canonicalHeight: number,
  shadeBias: number,
  jitter01: number,
  out: THREE.Color,
): void {
  const sunDot = nx * SUN_DIR_X + ny * SUN_DIR_Y + nz * SUN_DIR_Z;
  const upBias = ny * 0.35 + sunDot * 0.55 + shadeBias + (jitter01 - 0.5) * 0.08;
  const heightNorm = clamp(centerY / Math.max(0.2, canonicalHeight), 0, 1);
  // Subtle base AO darken near snowline so grounded bases feel anchored.
  const groundAo = centerY < 0.14 ? 0.88 + 0.12 * clamp((centerY + 0.2) / 0.34, 0, 1) : 1.0;
  const t = clamp(0.48 + upBias * 0.52 + (heightNorm - 0.35) * 0.14, 0, 1);

  if (t < 0.25) {
    out.copy(ROCK_BASE_SHADOW).lerp(ROCK_DARK_MID, t / 0.25);
  } else if (t < 0.55) {
    out.copy(ROCK_DARK_MID).lerp(ROCK_MID, (t - 0.25) / 0.3);
  } else if (t < 0.82) {
    out.copy(ROCK_MID).lerp(ROCK_LIT_MID, (t - 0.55) / 0.27);
  } else {
    out.copy(ROCK_LIT_MID).lerp(ROCK_HIGHLIGHT, (t - 0.82) / 0.18);
  }
  out.multiplyScalar(groundAo);
}

function shadeSnowColor(
  nx: number,
  ny: number,
  nz: number,
  shadeBias: number,
  jitter01: number,
  out: THREE.Color,
): void {
  const sunDot = nx * SUN_DIR_X + ny * SUN_DIR_Y + nz * SUN_DIR_Z;
  const t = clamp(0.55 + ny * 0.34 + sunDot * 0.25 + shadeBias * 0.4 + (jitter01 - 0.5) * 0.05, 0, 1);
  if (t < 0.42) {
    out.copy(SNOW_SHADE).lerp(SNOW_MID, t / 0.42);
  } else {
    out.copy(SNOW_MID).lerp(SNOW_BRIGHT, (t - 0.42) / 0.58);
  }
}

interface LobeRingSpec {
  readonly y: number;
  readonly rx: number;
  readonly rz: number;
  readonly offsetX?: number;
  readonly offsetZ?: number;
  readonly twist?: number;
  readonly radialWeights?: readonly number[];
}

interface LobeTransform {
  readonly tx?: number;
  readonly ty?: number;
  readonly tz?: number;
  readonly rx?: number;
  readonly ry?: number;
  readonly rz?: number;
}

const _lobeMat = new THREE.Matrix4();
const _lobePos = new THREE.Vector3();
const _lobeQuat = new THREE.Quaternion();
const _lobeEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _lobeScale = new THREE.Vector3(1, 1, 1);
const _lobeVec = new THREE.Vector3();

function buildTransformMatrix(xform?: LobeTransform): THREE.Matrix4 {
  _lobePos.set(xform?.tx ?? 0, xform?.ty ?? 0, xform?.tz ?? 0);
  _lobeEuler.set(xform?.rx ?? 0, xform?.ry ?? 0, xform?.rz ?? 0, 'YXZ');
  _lobeQuat.setFromEuler(_lobeEuler);
  _lobeScale.set(1, 1, 1);
  _lobeMat.compose(_lobePos, _lobeQuat, _lobeScale);
  return _lobeMat;
}

function transformTuple(v: Vec3Tuple, mat: THREE.Matrix4): Vec3Tuple {
  _lobeVec.set(v[0], v[1], v[2]).applyMatrix4(mat);
  return [_lobeVec.x, _lobeVec.y, _lobeVec.z];
}

class RockMeshBuilder {
  private readonly tris: PendingTriangle[] = [];
  private rockBoundsComputed = false;
  private rockScaleXZ = 1;
  private rockScaleY = 1;

  /**
   * Emits a triangle if non-degenerate (`area2 > 1e-7`).
   */
  pushTri(a: Vec3Tuple, b: Vec3Tuple, c: Vec3Tuple, kind: TriangleKind, shadeBias = 0): void {
    const e1x = b[0] - a[0];
    const e1y = b[1] - a[1];
    const e1z = b[2] - a[2];
    const e2x = c[0] - a[0];
    const e2y = c[1] - a[1];
    const e2z = c[2] - a[2];
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    if (cx * cx + cy * cy + cz * cz <= 1e-14) {
      return;
    }
    this.tris.push({ a, b, c, kind, shadeBias });
  }

  /**
   * Emits a watertight closed multi-ring faceted lobe with strictly outward CCW winding.
   * Angles step in `-theta` around `+Y` so `(ring[i], ring[next], upper[next])` faces outward.
   */
  emitFacetedLobe(
    sides: number,
    rings: readonly LobeRingSpec[],
    apex: { readonly x?: number; readonly y: number; readonly z?: number } | null,
    xform: LobeTransform | undefined,
    kind: TriangleKind,
    shadeBias = 0,
  ): void {
    if (rings.length < 1) return;
    const mat = buildTransformMatrix(xform);

    const ringVerts: Vec3Tuple[][] = [];
    for (let r = 0; r < rings.length; r++) {
      const spec = rings[r]!;
      const row: Vec3Tuple[] = [];
      const twist = spec.twist ?? 0;
      const ox = spec.offsetX ?? 0;
      const oz = spec.offsetZ ?? 0;
      for (let i = 0; i < sides; i++) {
        // Negative angle progression steps CCW around +Y when viewed from above, yielding outward side cross products.
        const ang = -((i / sides) * Math.PI * 2 + twist);
        const w = spec.radialWeights?.[i % spec.radialWeights.length] ?? 1.0;
        const local: Vec3Tuple = [
          ox + Math.cos(ang) * spec.rx * w,
          spec.y,
          oz + Math.sin(ang) * spec.rz * w,
        ];
        row.push(transformTuple(local, mat));
      }
      ringVerts.push(row);
    }

    const r0 = rings[0]!;
    const botCenter = transformTuple([r0.offsetX ?? 0, r0.y, r0.offsetZ ?? 0], mat);
    const botRow = ringVerts[0]!;
    for (let i = 0; i < sides; i++) {
      const next = (i + 1) % sides;
      this.pushTri(botCenter, botRow[next]!, botRow[i]!, kind, shadeBias - 0.12);
    }

    for (let r = 0; r < ringVerts.length - 1; r++) {
      const cur = ringVerts[r]!;
      const nxt = ringVerts[r + 1]!;
      for (let i = 0; i < sides; i++) {
        const next = (i + 1) % sides;
        const p00 = cur[i]!;
        const p01 = cur[next]!;
        const p10 = nxt[i]!;
        const p11 = nxt[next]!;
        if ((r + i) % 2 === 0) {
          this.pushTri(p00, p01, p11, kind, shadeBias);
          this.pushTri(p00, p11, p10, kind, shadeBias);
        } else {
          this.pushTri(p00, p01, p10, kind, shadeBias);
          this.pushTri(p01, p11, p10, kind, shadeBias);
        }
      }
    }

    const topRow = ringVerts[ringVerts.length - 1]!;
    const topSpec = rings[rings.length - 1]!;
    const topCenter = transformTuple(
      [apex?.x ?? topSpec.offsetX ?? 0, apex?.y ?? topSpec.y, apex?.z ?? topSpec.offsetZ ?? 0],
      mat,
    );
    for (let i = 0; i < sides; i++) {
      const next = (i + 1) % sides;
      this.pushTri(topCenter, topRow[i]!, topRow[next]!, kind, shadeBias + 0.08);
    }
  }

  /**
   * Emits a watertight deformed icosahedron (`detail = 0 | 1`) sharing corner positions before
   * vertex perturbation so smooth outline normals never crack.
   */
  emitFacetedPolyhedron(
    detail: 0 | 1,
    deformFn: (vx: number, vy: number, vz: number) => Vec3Tuple,
    xform: LobeTransform | undefined,
    kind: TriangleKind,
    shadeBias = 0,
  ): void {
    const raw = new THREE.IcosahedronGeometry(1, detail);
    const nonIdx = raw.index ? raw.toNonIndexed() : raw;
    if (nonIdx !== raw) raw.dispose();

    const pos = nonIdx.getAttribute('position');
    const uniqueVerts: Vec3Tuple[] = [];
    const vertMap = new Map<string, number>();
    const triVerts: number[] = [];

    try {
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        const key = `${Math.round(x * 10000)},${Math.round(y * 10000)},${Math.round(z * 10000)}`;
        let idx = vertMap.get(key);
        if (idx === undefined) {
          idx = uniqueVerts.length;
          vertMap.set(key, idx);
          uniqueVerts.push(deformFn(x, y, z));
        }
        triVerts.push(idx);
      }
    } finally {
      nonIdx.dispose();
    }

    const mat = buildTransformMatrix(xform);
    const transformed: Vec3Tuple[] = new Array(uniqueVerts.length);
    for (let i = 0; i < uniqueVerts.length; i++) {
      transformed[i] = transformTuple(uniqueVerts[i]!, mat);
    }

    for (let i = 0; i < triVerts.length; i += 3) {
      const a = transformed[triVerts[i]!]!;
      const b = transformed[triVerts[i + 1]!]!;
      const c = transformed[triVerts[i + 2]!]!;
      this.pushTri(a, b, c, kind, shadeBias);
    }
  }

  /**
   * Computes normalization scaling from the bare rock triangles so `maxHoriz(y >= 0) = 1.0`,
   * `maxY = canonicalHeight`, and `minY >= -baseDepth`, then applies that same transform to all
   * triangles (both rock and snow) so snow caps stay locked onto rock surfaces.
   */
  normalizeRockFootprint(canonicalHeight: number, baseDepth: number): void {
    if (this.rockBoundsComputed) return;
    let maxAboveY = 0.001;
    let maxHoriz = 0.001;

    for (let i = 0; i < this.tris.length; i++) {
      const tri = this.tris[i]!;
      if (tri.kind !== 'rock') continue;
      for (const v of [tri.a, tri.b, tri.c]) {
        if (v[1] > maxAboveY) maxAboveY = v[1];
        if (v[1] >= -0.02) {
          const r = Math.hypot(v[0], v[2]);
          if (r > maxHoriz) maxHoriz = r;
        }
      }
    }

    this.rockScaleXZ = 1.0 / maxHoriz;
    this.rockScaleY = canonicalHeight / maxAboveY;
    this.rockBoundsComputed = true;

    const floorThreshold = -baseDepth * 0.78;
    const floorHeadroom = baseDepth * 0.22;
    const scaleTuple = (v: Vec3Tuple): Vec3Tuple => {
      let sy = v[1] * this.rockScaleY;
      // Smooth monotonic compression keeps underground root depth >= -baseDepth without coplanar triangle collapse.
      if (sy < floorThreshold) {
        sy = floorThreshold - floorHeadroom * (1 - Math.exp((sy - floorThreshold) / floorHeadroom));
      }
      return [v[0] * this.rockScaleXZ, sy, v[2] * this.rockScaleXZ];
    };

    for (let i = 0; i < this.tris.length; i++) {
      const tri = this.tris[i]!;
      this.tris[i] = {
        a: scaleTuple(tri.a),
        b: scaleTuple(tri.b),
        c: scaleTuple(tri.c),
        kind: tri.kind,
        shadeBias: tri.shadeBias,
      };
    }
  }

  finalize(label: string, canonicalHeight: number): THREE.BufferGeometry {
    const triCount = this.tris.length;
    const vertCount = triCount * 3;
    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);

    for (let t = 0; t < triCount; t++) {
      const tri = this.tris[t]!;
      const a = tri.a;
      const b = tri.b;
      const c = tri.c;

      const e1x = b[0] - a[0];
      const e1y = b[1] - a[1];
      const e1z = b[2] - a[2];
      const e2x = c[0] - a[0];
      const e2y = c[1] - a[1];
      const e2z = c[2] - a[2];

      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;

      const centerY = (a[1] + b[1] + c[1]) / 3;
      const jitter01 = faceHash01(a[0], a[1], a[2], b[0], c[1]);
      if (tri.kind === 'snow') {
        shadeSnowColor(nx, ny, nz, tri.shadeBias, jitter01, _shadeColor);
      } else {
        shadeRockColor(nx, ny, nz, centerY, canonicalHeight, tri.shadeBias, jitter01, _shadeColor);
      }

      const verts: readonly [Vec3Tuple, Vec3Tuple, Vec3Tuple] = [a, b, c];
      for (let k = 0; k < 3; k++) {
        const v = verts[k]!;
        const idx3 = (t * 3 + k) * 3;
        positions[idx3] = v[0];
        positions[idx3 + 1] = v[1];
        positions[idx3 + 2] = v[2];
        normals[idx3] = nx;
        normals[idx3 + 1] = ny;
        normals[idx3 + 2] = nz;
        colors[idx3] = _shadeColor.r;
        colors[idx3 + 1] = _shadeColor.g;
        colors[idx3 + 2] = _shadeColor.b;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.name = label;
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    computeSmoothNormals(geo);
    return geo;
  }
}

function buildSpikyShard(builder: RockMeshBuilder, snowy: boolean): void {
  const metrics = ROCK_ARCHETYPE_METRICS.spiky_shard;

  // Main tall, sharp 5-sided central spire with mid-height kinked shoulder
  builder.emitFacetedLobe(
    5,
    [
      { y: -0.34, rx: 0.42, rz: 0.36, twist: 0.15, radialWeights: [1.0, 0.92, 1.05, 0.9, 1.04] },
      { y: 0.0, rx: 0.56, rz: 0.46, twist: 0.12, radialWeights: [1.04, 0.88, 1.08, 0.92, 1.02] },
      {
        y: 0.95,
        rx: 0.35,
        rz: 0.29,
        offsetX: -0.05,
        offsetZ: 0.02,
        twist: 0.22,
        radialWeights: [0.95, 1.08, 0.92, 1.02, 0.94],
      },
      {
        y: 1.92,
        rx: 0.17,
        rz: 0.14,
        offsetX: -0.07,
        offsetZ: -0.01,
        twist: 0.28,
        radialWeights: [1.0, 0.92, 1.05, 0.95, 1.02],
      },
    ],
    { x: -0.08, y: metrics.canonicalHeight, z: -0.03 },
    undefined,
    'rock',
    0.02,
  );

  // Sharp secondary shard on right flank
  builder.emitFacetedLobe(
    5,
    [
      { y: -0.32, rx: 0.25, rz: 0.22, radialWeights: [1.02, 0.9, 1.06, 0.92, 1.0] },
      { y: 0.0, rx: 0.33, rz: 0.28, radialWeights: [1.05, 0.88, 1.06, 0.94, 1.0] },
      { y: 0.62, rx: 0.18, rz: 0.16, offsetX: 0.03, twist: 0.18 },
    ],
    { x: 0.06, y: 1.28, z: 0.0 },
    { tx: 0.44, tz: 0.06, rz: -0.1, ry: 0.35 },
    'rock',
    -0.02,
  );

  // Front-left angular buttress lobe
  builder.emitFacetedLobe(
    5,
    [
      { y: -0.3, rx: 0.26, rz: 0.24 },
      { y: 0.0, rx: 0.35, rz: 0.31, radialWeights: [1.08, 0.9, 1.02, 0.94, 1.04] },
      { y: 0.42, rx: 0.21, rz: 0.19, offsetX: 0.04, offsetZ: -0.03 },
    ],
    { x: 0.08, y: 0.72, z: -0.06 },
    { tx: -0.32, tz: 0.24, ry: -0.45 },
    'rock',
    -0.05,
  );

  // Rear heel buttress for full 360-degree silhouette depth
  builder.emitFacetedLobe(
    5,
    [
      { y: -0.3, rx: 0.25, rz: 0.24 },
      { y: 0.0, rx: 0.32, rz: 0.3 },
      { y: 0.48, rx: 0.18, rz: 0.17, offsetZ: 0.04 },
    ],
    { x: 0.0, y: 0.88, z: 0.08 },
    { tx: 0.04, tz: -0.34, ry: 0.7 },
    'rock',
    -0.04,
  );

  if (snowy) {
    // Snow saddle pillow tucked in the notch between main spire and right shard
    builder.emitFacetedPolyhedron(
      1,
      (x, y, z) => {
        const sy = y < 0 ? y * 0.48 : y * 0.65;
        return [x * 0.2, sy * 0.16, z * 0.18];
      },
      { tx: 0.34, ty: 0.44, tz: 0.05, rz: -0.28 },
      'snow',
      0.06,
    );

    // Angled frosted snow ridge cap clinging along the windward left shoulder of main spire
    builder.emitFacetedLobe(
      5,
      [
        { y: 0.0, rx: 0.11, rz: 0.11 },
        { y: 0.32, rx: 0.15, rz: 0.14, offsetX: 0.03 },
        { y: 0.68, rx: 0.1, rz: 0.09, offsetX: 0.07 },
      ],
      { x: 0.11, y: 0.94, z: 0.0 },
      { tx: -0.34, ty: 0.9, tz: 0.02, rz: -0.18, ry: 0.2 },
      'snow',
      0.08,
    );

    // Banked snow drift collar on front-left buttress shoulder
    builder.emitFacetedPolyhedron(
      0,
      (x, y, z) => [x * 0.2, (y < 0 ? y * 0.4 : y * 0.75) * 0.13, z * 0.19],
      { tx: -0.3, ty: 0.5, tz: 0.23, rx: 0.2, rz: 0.28 },
      'snow',
      0.05,
    );
  }

  builder.normalizeRockFootprint(metrics.canonicalHeight, metrics.baseDepth);
}

function buildShardCluster(builder: RockMeshBuilder, snowy: boolean): void {
  const metrics = ROCK_ARCHETYPE_METRICS.shard_cluster;

  interface ShardSpec {
    readonly tx: number;
    readonly tz: number;
    readonly rBase: number;
    readonly height: number;
    readonly rx: number;
    readonly ry: number;
    readonly rz: number;
    readonly twist: number;
  }

  const shards: readonly ShardSpec[] = [
    // Central tall spire
    { tx: 0.02, tz: -0.1, rBase: 0.34, height: 2.0, rx: -0.02, ry: 0.2, rz: 0.03, twist: 0.15 },
    // Outer left outward-leaning shard
    { tx: -0.62, tz: 0.08, rBase: 0.25, height: 1.22, rx: 0.04, ry: 0.9, rz: 0.16, twist: 0.4 },
    // Inner back-left shard
    { tx: -0.28, tz: -0.28, rBase: 0.22, height: 1.16, rx: -0.08, ry: 1.6, rz: 0.07, twist: 0.1 },
    // Front-center shorter shard
    { tx: -0.04, tz: 0.4, rBase: 0.24, height: 0.96, rx: 0.1, ry: 2.3, rz: -0.03, twist: 0.25 },
    // Outer right leaning shard
    { tx: 0.56, tz: 0.12, rBase: 0.27, height: 1.25, rx: 0.03, ry: -0.7, rz: -0.17, twist: 0.35 },
    // Small front-right heel shard for grounded silhouette
    { tx: 0.44, tz: -0.28, rBase: 0.19, height: 0.78, rx: -0.1, ry: -1.4, rz: -0.1, twist: 0.05 },
  ];

  for (let i = 0; i < shards.length; i++) {
    const s = shards[i]!;
    builder.emitFacetedLobe(
      5,
      [
        { y: -0.32, rx: s.rBase * 0.82, rz: s.rBase * 0.74, twist: s.twist },
        {
          y: 0.0,
          rx: s.rBase,
          rz: s.rBase * 0.88,
          twist: s.twist,
          radialWeights: [1.05, 0.9, 1.06, 0.93, 1.0],
        },
        {
          y: s.height * 0.54,
          rx: s.rBase * 0.56,
          rz: s.rBase * 0.48,
          offsetX: 0.02,
          twist: s.twist + 0.12,
        },
      ],
      { x: 0.02, y: s.height, z: 0 },
      { tx: s.tx, tz: s.tz, rx: s.rx, ry: s.ry, rz: s.rz },
      'rock',
      i === 0 ? 0.03 : -0.02,
    );
  }

  if (snowy) {
    // Central snow pillow nestled between the shard bases
    builder.emitFacetedPolyhedron(
      1,
      (x, y, z) => [x * 0.3, (y < 0 ? y * 0.45 : y * 0.7) * 0.2, z * 0.28],
      { tx: 0.0, ty: 0.26, tz: 0.06 },
      'snow',
      0.06,
    );

    // Shoulder snow cap perched on upper-mid flank of main central shard
    builder.emitFacetedPolyhedron(
      0,
      (x, y, z) => [x * 0.14, (y < 0 ? y * 0.4 : y * 0.75) * 0.19, z * 0.14],
      { tx: -0.1, ty: 1.08, tz: -0.06, rx: 0.16, rz: 0.22 },
      'snow',
      0.09,
    );

    // Angled snow caps on outer left and outer right shards
    builder.emitFacetedPolyhedron(
      0,
      (x, y, z) => [x * 0.14, (y < 0 ? y * 0.4 : y * 0.75) * 0.14, z * 0.14],
      { tx: -0.67, ty: 0.66, tz: 0.08, rz: 0.28 },
      'snow',
      0.07,
    );
    builder.emitFacetedPolyhedron(
      0,
      (x, y, z) => [x * 0.15, (y < 0 ? y * 0.4 : y * 0.75) * 0.15, z * 0.14],
      { tx: 0.62, ty: 0.68, tz: 0.12, rz: -0.3 },
      'snow',
      0.07,
    );
  }

  builder.normalizeRockFootprint(metrics.canonicalHeight, metrics.baseDepth);
}

function buildLowShards(builder: RockMeshBuilder, snowy: boolean): void {
  const metrics = ROCK_ARCHETYPE_METRICS.low_shards;

  interface LowShardSpec {
    readonly tx: number;
    readonly tz: number;
    readonly rBase: number;
    readonly height: number;
    readonly rx: number;
    readonly ry: number;
    readonly rz: number;
    readonly twist: number;
  }

  const shards: readonly LowShardSpec[] = [
    // Central tallest angular fang (sets exact 0.72m jump-clearable height)
    { tx: -0.02, tz: -0.05, rBase: 0.22, height: 0.72, rx: -0.02, ry: 0.25, rz: 0.03, twist: 0.14 },
    // Outer left outward-leaning fang
    { tx: -0.64, tz: 0.08, rBase: 0.19, height: 0.56, rx: 0.04, ry: 0.95, rz: 0.2, twist: 0.38 },
    // Outer right outward-leaning fang
    { tx: 0.62, tz: 0.1, rBase: 0.2, height: 0.58, rx: 0.03, ry: -0.75, rz: -0.21, twist: 0.32 },
    // Back-left spike
    { tx: -0.32, tz: -0.48, rBase: 0.18, height: 0.52, rx: -0.14, ry: 1.65, rz: 0.1, twist: 0.08 },
    // Front-center fang
    { tx: 0.05, tz: 0.52, rBase: 0.19, height: 0.46, rx: 0.16, ry: 2.35, rz: -0.04, twist: 0.24 },
    // Back-right heel spike for 360-degree silhouette depth
    { tx: 0.42, tz: -0.4, rBase: 0.17, height: 0.44, rx: -0.12, ry: -1.45, rz: -0.14, twist: 0.06 },
  ];

  for (let i = 0; i < shards.length; i++) {
    const s = shards[i]!;
    builder.emitFacetedLobe(
      5,
      [
        { y: -0.28, rx: s.rBase * 0.82, rz: s.rBase * 0.74, twist: s.twist },
        {
          y: 0.0,
          rx: s.rBase,
          rz: s.rBase * 0.88,
          twist: s.twist,
          radialWeights: [1.05, 0.9, 1.06, 0.93, 1.0],
        },
        {
          y: s.height * 0.56,
          rx: s.rBase * 0.54,
          rz: s.rBase * 0.46,
          offsetX: 0.02,
          twist: s.twist + 0.12,
        },
      ],
      { x: 0.02, y: s.height, z: 0 },
      { tx: s.tx, tz: s.tz, rx: s.rx, ry: s.ry, rz: s.rz },
      'rock',
      i === 0 ? 0.03 : -0.02,
    );
  }

  if (snowy) {
    // Snow drifts anchored into the central base saddle and outer shard flanks, staying below the 0.72m tip
    builder.emitFacetedPolyhedron(
      1,
      (x, y, z) => [x * 0.26, (y < 0 ? y * 0.45 : y * 0.75) * 0.13, z * 0.24],
      { tx: 0.0, ty: 0.18, tz: 0.04 },
      'snow',
      0.06,
    );
    builder.emitFacetedPolyhedron(
      0,
      (x, y, z) => [x * 0.16, (y < 0 ? y * 0.45 : y * 0.75) * 0.11, z * 0.15],
      { tx: -0.66, ty: 0.24, tz: 0.09, rz: 0.24 },
      'snow',
      0.07,
    );
    builder.emitFacetedPolyhedron(
      0,
      (x, y, z) => [x * 0.16, (y < 0 ? y * 0.45 : y * 0.75) * 0.11, z * 0.15],
      { tx: 0.64, ty: 0.25, tz: 0.11, rz: -0.24 },
      'snow',
      0.07,
    );
  }

  builder.normalizeRockFootprint(metrics.canonicalHeight, metrics.baseDepth);
}

function buildLargeBoulder(builder: RockMeshBuilder, snowy: boolean): void {
  const metrics = ROCK_ARCHETYPE_METRICS.large_boulder;

  // Chunky polygonal low-poly boulder with crisp faceted planes & soft-tapered underground root
  builder.emitFacetedPolyhedron(
    1,
    (x, y, z) => {
      // Deterministic faceted perturbation by direction octant/angle
      const ang = Math.atan2(z, x);
      const radialMod =
        0.92 +
        0.11 * Math.cos(ang * 3.0 + 0.4) +
        0.07 * Math.sin(ang * 5.0 - 0.8) +
        (x > 0 && y > 0 ? 0.06 : 0);
      let sx = x * radialMod;
      let sz = z * (radialMod * 0.92);
      // Flatten top slightly like concept #3 while keeping crisp beveled facets
      let sy = y > 0.55 ? 0.55 + (y - 0.55) * 0.58 : y;
      // Gently flatten underside while preserving strict star-shape (zero degenerate triangles)
      if (sy < -0.52) {
        sy = -0.52 + (sy + 0.52) * 0.45;
        sx *= 0.88;
        sz *= 0.88;
      }
      // Shift above y = 0 with underground root extending into [-0.28..0]
      const liftedY = (sy + 0.5) * 0.98;
      return [sx, liftedY, sz];
    },
    { ry: 0.25 },
    'rock',
    0.02,
  );

  if (snowy) {
    // Watertight sculpted snow blanket cap hugging the boulder crown, leaving dark slate flanks exposed
    builder.emitFacetedLobe(
      10,
      [
        // Inner base buried comfortably inside the stone interior so zero z-fighting or floating gaps
        { y: 0.72, rx: 0.5, rz: 0.46 },
        // Outer scalloped snow eaves proud of upper stone shoulder
        {
          y: 0.96,
          rx: 0.88,
          rz: 0.8,
          twist: 0.15,
          radialWeights: [1.04, 0.94, 1.08, 0.96, 1.02, 0.93, 1.06, 0.97, 1.03, 0.95],
        },
        // Upper soft bevel shoulder
        {
          y: 1.24,
          rx: 0.7,
          rz: 0.64,
          twist: 0.2,
          radialWeights: [1.02, 0.96, 1.04, 0.95, 1.01, 0.96, 1.03, 0.97, 1.02, 0.96],
        },
        // Inner crown ring
        { y: 1.34, rx: 0.36, rz: 0.32, offsetX: -0.04, offsetZ: 0.02 },
      ],
      { x: -0.04, y: 1.38, z: 0.02 },
      undefined,
      'snow',
      0.08,
    );

    // Secondary banked snow lip hugging a lower right shoulder ledge
    builder.emitFacetedPolyhedron(
      0,
      (x, y, z) => [x * 0.22, (y < 0 ? y * 0.45 : y * 0.75) * 0.12, z * 0.2],
      { tx: 0.62, ty: 0.88, tz: 0.24, rz: -0.42 },
      'snow',
      0.05,
    );
  }

  builder.normalizeRockFootprint(metrics.canonicalHeight, metrics.baseDepth);
}

function buildRoundedStones(builder: RockMeshBuilder, snowy: boolean): void {
  const metrics = ROCK_ARCHETYPE_METRICS.rounded_stones;

  interface CobbleSpec {
    readonly tx: number;
    readonly ty: number;
    readonly tz: number;
    readonly rx: number;
    readonly ry: number;
    readonly rz: number;
    readonly rotY: number;
  }

  const cobbles: readonly CobbleSpec[] = [
    // Large central-rear main cobble
    { tx: -0.06, ty: 0.24, tz: -0.1, rx: 0.46, ry: 0.36, rz: 0.4, rotY: 0.3 },
    // Back-right medium cobble
    { tx: 0.38, ty: 0.18, tz: -0.2, rx: 0.34, ry: 0.27, rz: 0.31, rotY: -0.5 },
    // Right flank broad stone
    { tx: 0.56, ty: 0.12, tz: 0.14, rx: 0.38, ry: 0.23, rz: 0.33, rotY: 0.8 },
    // Left-back stone
    { tx: -0.46, ty: 0.14, tz: -0.08, rx: 0.33, ry: 0.23, rz: 0.31, rotY: -0.2 },
    // Front-left wide plump stone
    { tx: -0.44, ty: 0.08, tz: 0.34, rx: 0.4, ry: 0.21, rz: 0.3, rotY: 0.25 },
    // Front-center smaller cobble
    { tx: 0.14, ty: 0.06, tz: 0.44, rx: 0.29, ry: 0.19, rz: 0.25, rotY: -0.4 },
  ];

  for (let i = 0; i < cobbles.length; i++) {
    const c = cobbles[i]!;
    builder.emitFacetedPolyhedron(
      1,
      (x, y, z) => {
        // Soft cobble smoothing + deeper lower root into ground
        const ang = Math.atan2(z, x);
        const oval = 0.96 + 0.06 * Math.cos(ang * 2.0 + i);
        const sy = y < 0 ? y * 1.35 : y * 0.92;
        return [x * c.rx * oval, sy * c.ry, z * c.rz * oval];
      },
      { tx: c.tx, ty: c.ty, tz: c.tz, ry: c.rotY },
      'rock',
      i === 0 ? 0.03 : 0.0,
    );
  }

  if (snowy) {
    // Placed in the exact pre-normalized cobble coordinates so normalization keeps caps locked onto domes
    const pillows: ReadonlyArray<{
      readonly x: number;
      readonly y: number;
      readonly z: number;
      readonly rx: number;
      readonly ry: number;
      readonly rz: number;
      readonly rotY: number;
    }> = [
      { x: -0.06, y: 0.54, z: -0.1, rx: 0.32, ry: 0.058, rz: 0.28, rotY: 0.3 },
      { x: 0.38, y: 0.405, z: -0.2, rx: 0.23, ry: 0.062, rz: 0.21, rotY: -0.5 },
      { x: 0.56, y: 0.31, z: 0.14, rx: 0.26, ry: 0.058, rz: 0.22, rotY: 0.8 },
      { x: -0.44, y: 0.255, z: 0.34, rx: 0.27, ry: 0.052, rz: 0.2, rotY: 0.25 },
      // Saddle drift between central and front cobbles
      { x: 0.02, y: 0.22, z: 0.18, rx: 0.22, ry: 0.08, rz: 0.18, rotY: 0.0 },
    ];

    for (const p of pillows) {
      builder.emitFacetedPolyhedron(
        1,
        (x, y, z) => {
          const rSq = x * x + z * z;
          const sy = (y < 0 ? y * 0.5 : y * 0.85) * p.ry - rSq * p.ry * 0.9;
          return [x * p.rx, sy, z * p.rz];
        },
        { tx: p.x, ty: p.y, tz: p.z, ry: p.rotY },
        'snow',
        0.07,
      );
    }
  }

  builder.normalizeRockFootprint(metrics.canonicalHeight, metrics.baseDepth);
}

function buildConicalCluster(builder: RockMeshBuilder, snowy: boolean): void {
  const metrics = ROCK_ARCHETYPE_METRICS.conical_cluster;

  interface ConeSpec {
    readonly tx: number;
    readonly tz: number;
    readonly rBase: number;
    readonly height: number;
    readonly rx: number;
    readonly ry: number;
    readonly rz: number;
    readonly twist: number;
  }

  // Tightly huddled blunt-tipped domed cones matching concept #5
  const cones: readonly ConeSpec[] = [
    // Tall central rounded monolith
    { tx: -0.02, tz: -0.08, rBase: 0.46, height: 1.85, rx: 0.0, ry: 0.15, rz: 0.02, twist: 0.1 },
    // Left medium thick cone
    { tx: -0.45, tz: 0.08, rBase: 0.35, height: 1.18, rx: 0.02, ry: 0.7, rz: 0.08, twist: 0.25 },
    // Back-right plump dome cone
    { tx: 0.4, tz: -0.16, rBase: 0.37, height: 1.26, rx: -0.04, ry: -0.6, rz: -0.06, twist: 0.18 },
    // Front-right stout cone
    { tx: 0.34, tz: 0.28, rBase: 0.31, height: 1.0, rx: 0.05, ry: -1.1, rz: -0.05, twist: 0.3 },
    // Front-center/left lower cone
    { tx: -0.14, tz: 0.36, rBase: 0.28, height: 0.84, rx: 0.06, ry: 1.3, rz: 0.04, twist: 0.05 },
  ];

  for (let i = 0; i < cones.length; i++) {
    const c = cones[i]!;
    builder.emitFacetedLobe(
      7,
      [
        { y: -0.32, rx: c.rBase * 0.85, rz: c.rBase * 0.8, twist: c.twist },
        {
          y: 0.0,
          rx: c.rBase,
          rz: c.rBase * 0.92,
          twist: c.twist,
          radialWeights: [1.03, 0.95, 1.04, 0.96, 1.02, 0.95, 1.01],
        },
        { y: c.height * 0.48, rx: c.rBase * 0.74, rz: c.rBase * 0.68, twist: c.twist + 0.08 },
        // Blunt domed shoulder before tip
        { y: c.height * 0.84, rx: c.rBase * 0.42, rz: c.rBase * 0.38, twist: c.twist + 0.14 },
        { y: c.height * 0.96, rx: c.rBase * 0.19, rz: c.rBase * 0.17, twist: c.twist + 0.14 },
      ],
      { x: 0, y: c.height, z: 0 },
      { tx: c.tx, tz: c.tz, rx: c.rx, ry: c.ry, rz: c.rz },
      'rock',
      i === 0 ? 0.03 : -0.01,
    );
  }

  if (snowy) {
    // Plump snow caps perched on the blunt crowns of the monoliths + crevice drift (pre-normalized frame)
    const caps: ReadonlyArray<{
      readonly x: number;
      readonly y: number;
      readonly z: number;
      readonly rx: number;
      readonly ry: number;
      readonly rz: number;
    }> = [
      { x: -0.05, y: 1.76, z: -0.08, rx: 0.21, ry: 0.14, rz: 0.19 },
      { x: -0.53, y: 1.12, z: 0.08, rx: 0.17, ry: 0.1, rz: 0.16 },
      { x: 0.46, y: 1.2, z: -0.11, rx: 0.18, ry: 0.11, rz: 0.17 },
      // Crevice drift tucked in front saddle
      { x: 0.08, y: 0.56, z: 0.26, rx: 0.2, ry: 0.11, rz: 0.17 },
    ];

    for (let i = 0; i < caps.length; i++) {
      const cap = caps[i]!;
      const droop = i < 3 ? 1.35 : 0.45;
      builder.emitFacetedPolyhedron(
        1,
        (x, y, z) => {
          const rSq = x * x + z * z;
          const sy = (y < 0 ? y * 0.5 : y * 0.85) * cap.ry - rSq * cap.ry * droop;
          return [x * cap.rx, sy, z * cap.rz];
        },
        { tx: cap.x, ty: cap.y, tz: cap.z },
        'snow',
        0.07,
      );
    }
  }

  builder.normalizeRockFootprint(metrics.canonicalHeight, metrics.baseDepth);
}

function buildFlatLedge(builder: RockMeshBuilder, snowy: boolean): void {
  const metrics = ROCK_ARCHETYPE_METRICS.flat_ledge;

  // Broad, flat-topped irregular 10-sided faceted slab matching concept #6
  const edgeWeights = [1.02, 0.94, 1.05, 0.9, 0.98, 1.06, 0.93, 1.0, 0.92, 1.04];

  builder.emitFacetedLobe(
    10,
    [
      // Grounded root pad beneath snow surface
      { y: -0.24, rx: 0.56, rz: 0.44, radialWeights: edgeWeights },
      // Inward-tapered undercut side bevel at snowline
      { y: 0.04, rx: 0.74, rz: 0.58, radialWeights: edgeWeights },
      // Widest crisp chiseled rim edge
      { y: 0.3, rx: 1.0, rz: 0.78, radialWeights: edgeWeights },
      // Beveled upper plateau edge
      { y: 0.5, rx: 0.9, rz: 0.7, radialWeights: edgeWeights },
      // Subtle inner plateau ring so top isn't a single star fan
      { y: 0.55, rx: 0.46, rz: 0.36, offsetX: -0.03, offsetZ: 0.02 },
    ],
    { x: -0.02, y: metrics.canonicalHeight, z: 0.01 },
    undefined,
    'rock',
    0.04,
  );

  if (snowy) {
    // Broad sculpted snow blanket covering ~72% of the plateau, leaving crisp dark stone edge exposed
    builder.emitFacetedLobe(
      10,
      [
        // Inner base cleanly buried inside the plateau slab (zero z-fighting)
        { y: 0.44, rx: 0.48, rz: 0.38 },
        // Outer scalloped snow rim proud of the top plateau
        {
          y: 0.57,
          rx: 0.74,
          rz: 0.57,
          twist: 0.1,
          radialWeights: [1.03, 0.93, 1.06, 0.94, 1.01, 0.95, 1.05, 0.92, 1.02, 0.96],
        },
        // Gentle upper pillow swell
        { y: 0.63, rx: 0.54, rz: 0.42, offsetX: -0.03, offsetZ: 0.02 },
      ],
      { x: -0.03, y: 0.65, z: 0.02 },
      undefined,
      'snow',
      0.08,
    );
  }

  builder.normalizeRockFootprint(metrics.canonicalHeight, metrics.baseDepth);
}

/**
 * Builds a watertight, flat-shaded low-poly BufferGeometry with `color` and `aSmoothNormal`
 * attributes for one of the 7 stylized snow-field rock archetypes (`bare` or `snowy`).
 */
export function buildRockGeometry(
  archetype: RockArchetype,
  snowy: boolean,
  label = `Rock_${archetype}_${snowy ? 'snowy' : 'bare'}`,
): THREE.BufferGeometry {
  const builder = new RockMeshBuilder();
  switch (archetype) {
    case 'spiky_shard':
      buildSpikyShard(builder, snowy);
      break;
    case 'shard_cluster':
      buildShardCluster(builder, snowy);
      break;
    case 'low_shards':
      buildLowShards(builder, snowy);
      break;
    case 'large_boulder':
      buildLargeBoulder(builder, snowy);
      break;
    case 'rounded_stones':
      buildRoundedStones(builder, snowy);
      break;
    case 'conical_cluster':
      buildConicalCluster(builder, snowy);
      break;
    case 'flat_ledge':
      buildFlatLedge(builder, snowy);
      break;
    default: {
      const _exhaustive: never = archetype;
      throw new Error(`Unhandled rock archetype: ${String(_exhaustive)}`);
    }
  }
  return builder.finalize(label, ROCK_ARCHETYPE_METRICS[archetype].canonicalHeight);
}

/**
 * Builds and caches all 14 rock geometries (7 archetypes x bare/snowy variants) under `GraphicsUtils`.
 */
export function createRockModelAssets(gfx: GraphicsUtils): RockModelAssets {
  const variants = {} as Record<RockArchetype, RockVariantGeometries>;
  for (const archetype of ROCK_ARCHETYPES) {
    const bare = buildRockGeometry(archetype, false, `Rock_${archetype}_bare`);
    const snowy = buildRockGeometry(archetype, true, `Rock_${archetype}_snowy`);
    gfx.markAsCache(bare, bare.name);
    gfx.markAsCache(snowy, snowy.name);
    variants[archetype] = { bare, snowy };
  }
  return { variants };
}
