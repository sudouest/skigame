import * as THREE from 'three';
import type { GraphicsUtils } from '../graphicsUtils';
import { computeSmoothNormals } from '../smoothNormals';
import { dilateAtlasEdges } from '../spriteAtlas';

export interface AtlasTileRect {
  readonly px: number;
  readonly py: number;
  readonly pw: number;
  readonly ph: number;
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
}

export function makeAtlasTile(
  px: number,
  py: number,
  pw: number,
  ph: number,
  atlasSize = 1024,
  padPx = 2,
): AtlasTileRect {
  return {
    px,
    py,
    pw,
    ph,
    u0: (px + padPx) / atlasSize,
    // CanvasTexture uses flipY = true: canvas y grows downward while UV v grows upward.
    v0: 1 - (py + ph - padPx) / atlasSize,
    u1: (px + pw - padPx) / atlasSize,
    v1: 1 - (py + padPx) / atlasSize,
  };
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export interface PartTransform {
  readonly geometry: THREE.BufferGeometry;
  readonly tx?: number;
  readonly ty?: number;
  readonly tz?: number;
  readonly rx?: number;
  readonly ry?: number;
  readonly rz?: number;
  readonly sx?: number;
  readonly sy?: number;
  readonly sz?: number;
}

export interface ColoredGeometryPart extends PartTransform {
  readonly color: THREE.ColorRepresentation;
}

export interface TileMappingSpec<TTile extends string = string> {
  readonly tile: TTile;
  readonly swapUV?: boolean;
  readonly flipU?: boolean;
  readonly flipV?: boolean;
}

export interface TexturedGeometryPart<TTile extends string = string> extends PartTransform {
  readonly tile: TTile;
  readonly groupTiles?: Readonly<Record<number, TTile | TileMappingSpec<TTile>>>;
  readonly swapUV?: boolean;
  readonly flipU?: boolean;
  readonly flipV?: boolean;
}

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _scale = new THREE.Vector3();
const _normVec = new THREE.Vector3();
const _tmpColor = new THREE.Color();

function prepareTransformedParts(
  parts: readonly PartTransform[],
): { readonly geometries: THREE.BufferGeometry[]; readonly totalVertices: number } {
  const geometries: THREE.BufferGeometry[] = [];
  let totalVertices = 0;

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    const geom = p.geometry.index ? p.geometry.toNonIndexed() : p.geometry;
    if (geom !== p.geometry) {
      p.geometry.dispose();
    }

    _pos.set(p.tx ?? 0, p.ty ?? 0, p.tz ?? 0);
    _euler.set(p.rx ?? 0, p.ry ?? 0, p.rz ?? 0, 'YXZ');
    _quat.setFromEuler(_euler);
    _scale.set(p.sx ?? 1, p.sy ?? 1, p.sz ?? 1);
    _mat4.compose(_pos, _quat, _scale);

    const posAttr = geom.getAttribute('position');
    if (posAttr) {
      geom.applyMatrix4(_mat4);
      geom.computeVertexNormals();
      totalVertices += posAttr.count;
    }
    geometries.push(geom);
  }

  return { geometries, totalVertices };
}

function resolveGroupMapping<TTile extends string>(
  part: TexturedGeometryPart<TTile>,
  materialIndex: number,
): TileMappingSpec<TTile> {
  const override = part.groupTiles?.[materialIndex];
  if (typeof override === 'string') {
    return {
      tile: override,
      swapUV: part.swapUV,
      flipU: part.flipU,
      flipV: part.flipV,
    };
  }
  if (override) {
    return override;
  }
  return {
    tile: part.tile,
    swapUV: part.swapUV,
    flipU: part.flipU,
    flipV: part.flipV,
  };
}

/**
 * Merges multiple UV-mapped BufferGeometries into a single non-indexed BufferGeometry
 * remapping per-group UVs into `tiles`, optionally computing `aSmoothNormal`.
 */
export function buildMergedTexturedGeometry<TTile extends string>(
  parts: readonly TexturedGeometryPart<TTile>[],
  tiles: Readonly<Record<TTile, AtlasTileRect>>,
  label: string,
  withSmoothNormals = true,
): THREE.BufferGeometry {
  const { geometries: prepared, totalVertices } = prepareTransformedParts(parts);

  const positions = new Float32Array(totalVertices * 3);
  const normals = new Float32Array(totalVertices * 3);
  const uvs = new Float32Array(totalVertices * 2);

  let writeVertex = 0;
  for (let i = 0; i < prepared.length; i++) {
    const geom = prepared[i]!;
    const part = parts[i]!;
    const posAttr = geom.getAttribute('position');
    const normAttr = geom.getAttribute('normal');
    const uvAttr = geom.getAttribute('uv');

    if (posAttr && normAttr) {
      const count = posAttr.count;
      const vertexMapping = new Array<TileMappingSpec<TTile>>(count);
      const defaultSpec: TileMappingSpec<TTile> = {
        tile: part.tile,
        swapUV: part.swapUV,
        flipU: part.flipU,
        flipV: part.flipV,
      };
      vertexMapping.fill(defaultSpec);

      if (geom.groups.length > 0 && part.groupTiles) {
        for (let g = 0; g < geom.groups.length; g++) {
          const grp = geom.groups[g]!;
          const spec = resolveGroupMapping(part, grp.materialIndex ?? 0);
          const end = Math.min(count, grp.start + grp.count);
          for (let v = grp.start; v < end; v++) {
            vertexMapping[v] = spec;
          }
        }
      }

      for (let v = 0; v < count; v++) {
        const dstIdx = writeVertex + v;
        const i3 = dstIdx * 3;
        const i2 = dstIdx * 2;

        positions[i3] = posAttr.getX(v);
        positions[i3 + 1] = posAttr.getY(v);
        positions[i3 + 2] = posAttr.getZ(v);

        _normVec.set(normAttr.getX(v), normAttr.getY(v), normAttr.getZ(v)).normalize();
        normals[i3] = _normVec.x;
        normals[i3 + 1] = _normVec.y;
        normals[i3 + 2] = _normVec.z;

        const spec = vertexMapping[v]!;
        const rect = tiles[spec.tile];
        let u = uvAttr ? clamp01(uvAttr.getX(v)) : 0.5;
        let vv = uvAttr ? clamp01(uvAttr.getY(v)) : 0.5;
        if (spec.swapUV) {
          const tmp = u;
          u = vv;
          vv = tmp;
        }
        if (spec.flipU) u = 1 - u;
        if (spec.flipV) vv = 1 - vv;

        uvs[i2] = rect.u0 + u * (rect.u1 - rect.u0);
        uvs[i2 + 1] = rect.v0 + vv * (rect.v1 - rect.v0);
      }

      writeVertex += count;
    }
    geom.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.name = label;
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();

  if (withSmoothNormals) {
    computeSmoothNormals(merged);
  }
  return merged;
}

/**
 * Merges multiple colored primitive BufferGeometries into a single flat-shaded non-indexed
 * vertex-colored BufferGeometry and optionally computes `aSmoothNormal` for gap-free outlines.
 */
export function buildMergedColoredGeometry(
  parts: readonly ColoredGeometryPart[],
  label: string,
  withSmoothNormals = true,
): THREE.BufferGeometry {
  const { geometries: prepared, totalVertices } = prepareTransformedParts(parts);

  const positions = new Float32Array(totalVertices * 3);
  const normals = new Float32Array(totalVertices * 3);
  const colors = new Float32Array(totalVertices * 3);

  let writeOffset = 0;
  for (let i = 0; i < prepared.length; i++) {
    const geom = prepared[i]!;
    const part = parts[i]!;
    const posAttr = geom.getAttribute('position');
    const normAttr = geom.getAttribute('normal');
    _tmpColor.set(part.color);

    if (posAttr && normAttr) {
      for (let v = 0; v < posAttr.count; v++) {
        const i3 = (writeOffset + v) * 3;
        positions[i3] = posAttr.getX(v);
        positions[i3 + 1] = posAttr.getY(v);
        positions[i3 + 2] = posAttr.getZ(v);

        _normVec.set(normAttr.getX(v), normAttr.getY(v), normAttr.getZ(v)).normalize();
        normals[i3] = _normVec.x;
        normals[i3 + 1] = _normVec.y;
        normals[i3 + 2] = _normVec.z;

        colors[i3] = _tmpColor.r;
        colors[i3 + 1] = _tmpColor.g;
        colors[i3 + 2] = _tmpColor.b;
      }
      writeOffset += posAttr.count;
    }
    geom.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.name = label;
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();

  if (withSmoothNormals) {
    computeSmoothNormals(merged);
  }
  return merged;
}

export function makeHeadlessFallbackTexture(
  gfx: GraphicsUtils,
  label: string,
  r: number,
  g: number,
  b: number,
  a: number,
): THREE.DataTexture {
  const w = 8;
  const h = 8;
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.name = label;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  gfx.markAsCache(tex, label);
  return tex;
}

/**
 * Renders a procedural Canvas2D texture (with optional transparent RGB edge dilation)
 * in browsers or synthesizes a tracked 8x8 DataTexture fallback in headless Node environments.
 */
export function createProceduralCanvasTexture(
  gfx: GraphicsUtils,
  width: number,
  height: number,
  drawFn: (ctx: CanvasRenderingContext2D) => void,
  label: string,
  fallbackRgba: readonly [number, number, number, number],
  dilatePasses = 0,
): THREE.Texture {
  if (typeof document === 'undefined') {
    return makeHeadlessFallbackTexture(
      gfx,
      `${label}Fallback`,
      fallbackRgba[0],
      fallbackRgba[1],
      fallbackRgba[2],
      fallbackRgba[3],
    );
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error(`Failed to create 2D context for ${label}`);
  }
  drawFn(ctx);

  if (dilatePasses > 0) {
    const imgData = ctx.getImageData(0, 0, width, height);
    dilateAtlasEdges(imgData.data, width, height, dilatePasses);
    ctx.putImageData(imgData, 0, 0);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.name = label;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  gfx.markAsCache(tex, label);
  return tex;
}

export function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

export function drawFolkStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  color: string,
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'round';
  ctx.lineWidth = 3.2;

  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 4;
    const r = i % 2 === 0 ? outerR : innerR;
    ctx.beginPath();
    ctx.moveTo(cx - Math.cos(a) * r, cy - Math.sin(a) * r);
    ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    ctx.stroke();
  }

  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const r = (i % 2 === 0 ? outerR : innerR) * 0.88;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 2.3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/**
 * Builds a closed non-indexed tapered vertical rectangular timber post with guaranteed
 * outward CCW winding and clean [0, 1] UVs per face (`groups[0]` side faces, `groups[1]` caps).
 */
export function buildTaperedPostGeometry(
  wBot: number,
  dBot: number,
  wTop: number,
  dTop: number,
  yBot: number,
  yTop: number,
): THREE.BufferGeometry {
  const hwB = wBot * 0.5;
  const hdB = dBot * 0.5;
  const hwT = wTop * 0.5;
  const hdT = dTop * 0.5;

  const b0: readonly [number, number, number] = [-hwB, yBot, hdB];
  const b1: readonly [number, number, number] = [hwB, yBot, hdB];
  const b2: readonly [number, number, number] = [hwB, yBot, -hdB];
  const b3: readonly [number, number, number] = [-hwB, yBot, -hdB];

  const t0: readonly [number, number, number] = [-hwT, yTop, hdT];
  const t1: readonly [number, number, number] = [hwT, yTop, hdT];
  const t2: readonly [number, number, number] = [hwT, yTop, -hdT];
  const t3: readonly [number, number, number] = [-hwT, yTop, -hdT];

  const positions: number[] = [];
  const uvs: number[] = [];

  const pushTri = (
    p0: readonly [number, number, number],
    uv0: readonly [number, number],
    p1: readonly [number, number, number],
    uv1: readonly [number, number],
    p2: readonly [number, number, number],
    uv2: readonly [number, number],
  ): void => {
    positions.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
    uvs.push(uv0[0], uv0[1], uv1[0], uv1[1], uv2[0], uv2[1]);
  };

  const pushQuad = (
    p0: readonly [number, number, number],
    p1: readonly [number, number, number],
    p2: readonly [number, number, number],
    p3: readonly [number, number, number],
  ): void => {
    pushTri(p0, [0, 0], p1, [1, 0], p2, [1, 1]);
    pushTri(p0, [0, 0], p2, [1, 1], p3, [0, 1]);
  };

  // Side faces (vertices 0..23 -> materialIndex 0)
  pushQuad(b0, b1, t1, t0); // +Z front
  pushQuad(b1, b2, t2, t1); // +X right
  pushQuad(b2, b3, t3, t2); // -Z back
  pushQuad(b3, b0, t0, t3); // -X left

  // Caps (vertices 24..35 -> materialIndex 1)
  pushQuad(t0, t1, t2, t3); // +Y top
  pushQuad(b3, b2, b1, b0); // -Y bottom

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  geo.addGroup(0, 24, 0);
  geo.addGroup(24, 12, 1);
  return geo;
}

/**
 * Mirrors a non-indexed BufferGeometry across the X=0 plane while preserving outward CCW
 * triangle winding (negates X on positions, normals, and optional `aSmoothNormal`, and swaps
 * vertices `(i + 1, i + 2)` in each triangle). Avoids negative object scaling with BackSide outlines.
 */
export function mirrorNonIndexedGeometryX(
  src: THREE.BufferGeometry,
  label?: string,
): THREE.BufferGeometry {
  if (src.index !== null) {
    throw new Error('mirrorNonIndexedGeometryX requires a non-indexed BufferGeometry');
  }
  const dst = new THREE.BufferGeometry();
  dst.name = label ?? `${src.name || 'Geo'}_MirrorX`;

  const posAttr = src.getAttribute('position');
  if (!posAttr) {
    throw new Error('mirrorNonIndexedGeometryX requires a position attribute');
  }
  const vertCount = posAttr.count;
  const mirroredPos = new Float32Array(vertCount * 3);
  const normAttr = src.getAttribute('normal');
  const mirroredNorm = normAttr ? new Float32Array(vertCount * 3) : null;
  const uvAttr = src.getAttribute('uv');
  const mirroredUv = uvAttr ? new Float32Array(vertCount * 2) : null;
  const smoothAttr = src.getAttribute('aSmoothNormal');
  const mirroredSmooth = smoothAttr ? new Float32Array(vertCount * 3) : null;
  const colorAttr = src.getAttribute('color');
  const mirroredColor = colorAttr ? new Float32Array(vertCount * 3) : null;

  const copyVertex = (srcIdx: number, dstIdx: number): void => {
    const d3 = dstIdx * 3;
    mirroredPos[d3] = -posAttr.getX(srcIdx);
    mirroredPos[d3 + 1] = posAttr.getY(srcIdx);
    mirroredPos[d3 + 2] = posAttr.getZ(srcIdx);
    if (normAttr && mirroredNorm) {
      mirroredNorm[d3] = -normAttr.getX(srcIdx);
      mirroredNorm[d3 + 1] = normAttr.getY(srcIdx);
      mirroredNorm[d3 + 2] = normAttr.getZ(srcIdx);
    }
    if (smoothAttr && mirroredSmooth) {
      mirroredSmooth[d3] = -smoothAttr.getX(srcIdx);
      mirroredSmooth[d3 + 1] = smoothAttr.getY(srcIdx);
      mirroredSmooth[d3 + 2] = smoothAttr.getZ(srcIdx);
    }
    if (colorAttr && mirroredColor) {
      mirroredColor[d3] = colorAttr.getX(srcIdx);
      mirroredColor[d3 + 1] = colorAttr.getY(srcIdx);
      mirroredColor[d3 + 2] = colorAttr.getZ(srcIdx);
    }
    if (uvAttr && mirroredUv) {
      const d2 = dstIdx * 2;
      mirroredUv[d2] = uvAttr.getX(srcIdx);
      mirroredUv[d2 + 1] = uvAttr.getY(srcIdx);
    }
  };

  for (let i = 0; i + 2 < vertCount; i += 3) {
    copyVertex(i, i);
    copyVertex(i + 2, i + 1);
    copyVertex(i + 1, i + 2);
  }

  dst.setAttribute('position', new THREE.Float32BufferAttribute(mirroredPos, 3));
  if (mirroredNorm) {
    dst.setAttribute('normal', new THREE.Float32BufferAttribute(mirroredNorm, 3));
  }
  if (mirroredUv) {
    dst.setAttribute('uv', new THREE.Float32BufferAttribute(mirroredUv, 2));
  }
  if (mirroredColor) {
    dst.setAttribute('color', new THREE.Float32BufferAttribute(mirroredColor, 3));
  }
  if (mirroredSmooth) {
    dst.setAttribute('aSmoothNormal', new THREE.Float32BufferAttribute(mirroredSmooth, 3));
  }
  if (!mirroredNorm) {
    dst.computeVertexNormals();
  }
  for (let i = 0; i < src.groups.length; i++) {
    const grp = src.groups[i]!;
    dst.addGroup(grp.start, grp.count, grp.materialIndex);
  }
  dst.computeBoundingBox();
  dst.computeBoundingSphere();
  return dst;
}

export interface ExtrudedPlaqueSpec {
  readonly contourUV: readonly (readonly [number, number])[];
  readonly width: number;
  readonly height: number;
  readonly yBottom: number;
  readonly depth: number;
  readonly zCenter: number;
  readonly frontTile: AtlasTileRect;
  readonly edgeTile: AtlasTileRect;
  readonly centerU: number;
  readonly centerV: number;
  readonly label: string;
}

function mapTileU(tile: AtlasTileRect, u: number): number {
  return tile.u0 + clamp01(u) * (tile.u1 - tile.u0);
}

function mapTileV(tile: AtlasTileRect, v: number): number {
  return tile.v0 + clamp01(v) * (tile.v1 - tile.v0);
}

/**
 * Extrudes a star-convex UV contour into a closed 3D plaque geometry with separate front,
 * back, and perimeter edge UVs plus smooth normals for inverted-hull outlines.
 */
export function buildExtrudedPlaqueGeometry(spec: ExtrudedPlaqueSpec): THREE.BufferGeometry {
  const {
    contourUV,
    width,
    height,
    yBottom,
    depth,
    zCenter,
    frontTile,
    edgeTile,
    centerU,
    centerV,
    label,
  } = spec;
  const n = contourUV.length;
  const zFront = zCenter + depth * 0.5;
  const zBack = zCenter - depth * 0.5;
  const cx = (centerU - 0.5) * width;
  const cy = yBottom + centerV * height;

  const perimeterCum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const [u0, v0] = contourUV[i]!;
    const [u1, v1] = contourUV[(i + 1) % n]!;
    const dx = (u1 - u0) * width;
    const dy = (v1 - v0) * height;
    perimeterCum[i + 1] = perimeterCum[i]! + Math.hypot(dx, dy);
  }
  const totalPerimeter = Math.max(1e-6, perimeterCum[n]!);

  const positions: number[] = [];
  const uvs: number[] = [];

  const pushTri = (
    ax: number,
    ay: number,
    az: number,
    au: number,
    av: number,
    bx: number,
    by: number,
    bz: number,
    bu: number,
    bv: number,
    cxp: number,
    cyp: number,
    czp: number,
    cu: number,
    cv: number,
  ): void => {
    positions.push(ax, ay, az, bx, by, bz, cxp, cyp, czp);
    uvs.push(au, av, bu, bv, cu, cv);
  };

  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const [u0, v0] = contourUV[i]!;
    const [u1, v1] = contourUV[next]!;
    const x0 = (u0 - 0.5) * width;
    const y0 = yBottom + v0 * height;
    const x1 = (u1 - 0.5) * width;
    const y1 = yBottom + v1 * height;
    if (Math.hypot(x1 - x0, y1 - y0) <= 1e-7) continue;

    // Front face (+Z normal, CCW fan)
    pushTri(
      cx,
      cy,
      zFront,
      mapTileU(frontTile, centerU),
      mapTileV(frontTile, centerV),
      x0,
      y0,
      zFront,
      mapTileU(frontTile, u0),
      mapTileV(frontTile, v0),
      x1,
      y1,
      zFront,
      mapTileU(frontTile, u1),
      mapTileV(frontTile, v1),
    );

    // Back face (-Z normal, reversed fan)
    pushTri(
      cx,
      cy,
      zBack,
      mapTileU(edgeTile, centerU),
      mapTileV(edgeTile, centerV),
      x1,
      y1,
      zBack,
      mapTileU(edgeTile, u1),
      mapTileV(edgeTile, v1),
      x0,
      y0,
      zBack,
      mapTileU(edgeTile, u0),
      mapTileV(edgeTile, v0),
    );

    // Perimeter thickness edge (outward normal)
    const s0 = perimeterCum[i]! / totalPerimeter;
    const s1 = perimeterCum[i + 1]! / totalPerimeter;
    const edgeU0 = mapTileU(edgeTile, s0);
    const edgeU1 = mapTileU(edgeTile, s1);
    const edgeVFront = mapTileV(edgeTile, 0.85);
    const edgeVBack = mapTileV(edgeTile, 0.15);

    pushTri(
      x0,
      y0,
      zFront,
      edgeU0,
      edgeVFront,
      x0,
      y0,
      zBack,
      edgeU0,
      edgeVBack,
      x1,
      y1,
      zBack,
      edgeU1,
      edgeVBack,
    );
    pushTri(
      x0,
      y0,
      zFront,
      edgeU0,
      edgeVFront,
      x1,
      y1,
      zBack,
      edgeU1,
      edgeVBack,
      x1,
      y1,
      zFront,
      edgeU1,
      edgeVFront,
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.name = label;
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  computeSmoothNormals(geo);
  return geo;
}

export const SIGN_FONT_FAMILY =
  'Outfit, system-ui, -apple-system, BlinkMacSystemFont, sans-serif';

function measureSingleGlyphWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  fontPx: number,
): number {
  const fn = (ctx as unknown as { measureText?: (s: string) => { width?: number } }).measureText;
  if (typeof fn === 'function') {
    const metrics = fn.call(ctx, text);
    if (
      metrics &&
      typeof metrics.width === 'number' &&
      Number.isFinite(metrics.width) &&
      metrics.width > 0
    ) {
      return metrics.width;
    }
  }
  return text.length * fontPx * 0.62;
}

export function measureTrackedTitleWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  fontPx: number,
): number {
  if (text.length === 0) return 0;
  const letterTrack = fontPx * 0.055;
  const spaceAdv = Math.max(fontPx * 0.4, measureSingleGlyphWidth(ctx, ' ', fontPx) * 1.45);
  let total = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === ' ') {
      total += spaceAdv;
    } else {
      total += measureSingleGlyphWidth(ctx, ch, fontPx);
      if (i + 1 < text.length && text[i + 1] !== ' ') {
        total += letterTrack;
      }
    }
  }
  return total;
}

export function drawTrackedTitleText(
  ctx: CanvasRenderingContext2D,
  text: string,
  startX: number,
  y: number,
  fontPx: number,
  mode: 'fill' | 'stroke',
): void {
  const letterTrack = fontPx * 0.055;
  const spaceAdv = Math.max(fontPx * 0.4, measureSingleGlyphWidth(ctx, ' ', fontPx) * 1.45);
  let cursorX = startX;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === ' ') {
      cursorX += spaceAdv;
      continue;
    }
    const chW = measureSingleGlyphWidth(ctx, ch, fontPx);
    if (mode === 'stroke') {
      ctx.strokeText(ch, cursorX, y);
    } else {
      ctx.fillText(ch, cursorX, y);
    }
    cursorX += chW;
    if (i + 1 < text.length && text[i + 1] !== ' ') {
      cursorX += letterTrack;
    }
  }
}

export type Vec3Tuple = readonly [number, number, number];
export type Vec2Tuple = readonly [number, number];

/** Returns 1 for outward CCW winding, 0 for flipped winding, or -1 for degenerate triangles. */
function evalOutwardWinding(a: Vec3Tuple, b: Vec3Tuple, c: Vec3Tuple, centroid: Vec3Tuple): -1 | 0 | 1 {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  if (nx * nx + ny * ny + nz * nz <= 1e-16) return -1;
  const mx = (a[0] + b[0] + c[0]) / 3 - centroid[0];
  const my = (a[1] + b[1] + c[1]) / 3 - centroid[1];
  const mz = (a[2] + b[2] + c[2]) / 3 - centroid[2];
  return nx * mx + ny * my + nz * mz >= 0 ? 1 : 0;
}

export function pushOutwardTri(
  positions: number[], a: Vec3Tuple, b: Vec3Tuple, c: Vec3Tuple, centroid: Vec3Tuple,
): void {
  const w = evalOutwardWinding(a, b, c, centroid);
  if (w < 0) return;
  if (w === 1) positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  else positions.push(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2]);
}

export function pushOutwardQuad(
  positions: number[], a: Vec3Tuple, b: Vec3Tuple, c: Vec3Tuple, d: Vec3Tuple, centroid: Vec3Tuple,
): void {
  pushOutwardTri(positions, a, b, c, centroid);
  pushOutwardTri(positions, a, c, d, centroid);
}

export function pushOutwardTriUv(
  positions: number[], uvs: number[],
  a: Vec3Tuple, ua: Vec2Tuple, b: Vec3Tuple, ub: Vec2Tuple, c: Vec3Tuple, uc: Vec2Tuple,
  centroid: Vec3Tuple,
): void {
  const w = evalOutwardWinding(a, b, c, centroid);
  if (w < 0) return;
  if (w === 1) {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    uvs.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
  } else {
    positions.push(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2]);
    uvs.push(ua[0], ua[1], uc[0], uc[1], ub[0], ub[1]);
  }
}

export function pushOutwardQuadUv(
  positions: number[], uvs: number[],
  a: Vec3Tuple, ua: Vec2Tuple, b: Vec3Tuple, ub: Vec2Tuple,
  c: Vec3Tuple, uc: Vec2Tuple, d: Vec3Tuple, ud: Vec2Tuple,
  centroid: Vec3Tuple,
): void {
  pushOutwardTriUv(positions, uvs, a, ua, b, ub, c, uc, centroid);
  pushOutwardTriUv(positions, uvs, a, ua, c, uc, d, ud, centroid);
}

export function paintAtlasTile(
  ctx: CanvasRenderingContext2D, tile: AtlasTileRect, paint: (tile: AtlasTileRect) => void,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(tile.px, tile.py, tile.pw, tile.ph);
  ctx.clip();
  paint(tile);
  ctx.restore();
}

/** Closed triangular pediment prism spanning `z in [backZ, frontZ]` (`groups[0]` gable faces, `groups[1]` slopes + bottom). */
export function buildTriangularPedimentPrismGeometry(
  halfWidth: number, baseY: number, apexY: number, frontZ: number, backZ = -frontZ,
): THREE.BufferGeometry {
  const fL: Vec3Tuple = [-halfWidth, baseY, frontZ], fR: Vec3Tuple = [halfWidth, baseY, frontZ], fT: Vec3Tuple = [0, apexY, frontZ];
  const bL: Vec3Tuple = [-halfWidth, baseY, backZ], bR: Vec3Tuple = [halfWidth, baseY, backZ], bT: Vec3Tuple = [0, apexY, backZ];
  const pos: number[] = [];
  const uv: number[] = [];
  const pushTri = (a: Vec3Tuple, ua: Vec2Tuple, b: Vec3Tuple, ub: Vec2Tuple, c: Vec3Tuple, uc: Vec2Tuple): void => {
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    uv.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
  };

  pushTri(fL, [0, 0], fR, [1, 0], fT, [0.5, 1]);
  pushTri(bR, [0, 0], bL, [1, 0], bT, [0.5, 1]);
  pushTri(fL, [0, 0], fT, [1, 1], bT, [1, 0]);
  pushTri(fL, [0, 0], bT, [1, 0], bL, [0, 1]);
  pushTri(fR, [0, 0], bT, [1, 0], fT, [1, 1]);
  pushTri(fR, [0, 0], bR, [0, 1], bT, [1, 0]);
  pushTri(fL, [0, 0], bL, [0, 1], bR, [1, 1]);
  pushTri(fL, [0, 0], bR, [1, 1], fR, [1, 0]);

  const geo = new THREE.BufferGeometry();
  geo.addGroup(0, 6, 0);
  geo.addGroup(6, 18, 1);
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return geo;
}

export function addPartWithOptionalOutline(
  gfx: GraphicsUtils,
  parent: THREE.Group,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  outlineMat: THREE.Material | undefined,
  label: string,
  outlineLabel = `${label}Outline`,
): { mesh: THREE.Mesh; outline: THREE.Mesh | null } {
  const mesh = gfx.createMesh(geo, mat, label);
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  parent.add(mesh);

  let outline: THREE.Mesh | null = null;
  if (outlineMat) {
    outline = gfx.createMesh(geo, outlineMat, outlineLabel);
    outline.castShadow = false;
    outline.receiveShadow = false;
    parent.add(outline);
  }
  return { mesh, outline };
}
