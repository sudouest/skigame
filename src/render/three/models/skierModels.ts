import * as THREE from 'three';
import type { GraphicsUtils } from '../graphicsUtils';
import {
  buildMergedColoredGeometry,
  buildTaperedPostGeometry,
  type ColoredGeometryPart,
} from './proceduralModelUtils';

export const SKIER_VARIANTS = [
  'fox',
  'badger',
  'jackalope',
  'gnome',
  'nutcracker',
  'clockwork',
] as const;

export type SkierVariant = (typeof SKIER_VARIANTS)[number];

export interface SkierAnimatedSegmentDef {
  readonly id: string;
  /** Local pivot offset relative to attachment group (for seg 0) or previous segment's pivot (for seg > 0). */
  readonly pivot: readonly [number, number, number];
  readonly geo: THREE.BufferGeometry;
  readonly glowGeo?: THREE.BufferGeometry;
  readonly glowName?: string;
}

export interface SkierAnimatedParts {
  readonly foxTail?: readonly SkierAnimatedSegmentDef[];
  readonly foxScarf?: readonly SkierAnimatedSegmentDef[];
  readonly jackalopeUpperScarf?: readonly SkierAnimatedSegmentDef[];
  readonly jackalopeLowerScarf?: readonly SkierAnimatedSegmentDef[];
  readonly jackalopeLeftEar?: SkierAnimatedSegmentDef;
  readonly jackalopeRightEar?: SkierAnimatedSegmentDef;
  readonly badgerLantern?: SkierAnimatedSegmentDef;
  readonly gnomeHat?: readonly SkierAnimatedSegmentDef[];
}

export interface SkierCharacterGeometries {
  readonly leftSkiGeo: THREE.BufferGeometry;
  readonly rightSkiGeo: THREE.BufferGeometry;
  readonly leftLegGeo: THREE.BufferGeometry;
  readonly rightLegGeo: THREE.BufferGeometry;
  readonly upperBodyGeo: THREE.BufferGeometry;
  readonly headGeo: THREE.BufferGeometry;
  readonly leftArmGeo: THREE.BufferGeometry;
  readonly rightArmGeo: THREE.BufferGeometry;
  readonly headGlowGeo?: THREE.BufferGeometry;
  readonly rightArmGlowGeo?: THREE.BufferGeometry;
  readonly animated?: SkierAnimatedParts;
}

interface PartTransformOptions {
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

type Vec3 = readonly [number, number, number];

const DEFAULT_PALETTES: Readonly<Record<SkierVariant, readonly [string, string, string, string]>> = {
  fox: ['#2b6b84', '#cc5c2c', '#d9a63d', '#2d7b92'],
  badger: ['#ece0cb', '#6a5f4d', '#a83834', '#8b6d4b'],
  jackalope: ['#8f7356', '#725941', '#b63842', '#cfd8e3'],
  gnome: ['#3b6987', '#5d4536', '#9b2c2a', '#c29b68'],
  nutcracker: ['#246a5a', '#b82a2a', '#e3b64c', '#9f2b2a'],
  clockwork: ['#c99c52', '#8f6530', '#f4efe2', '#b78e59'],
};

const SKI_FLAT_HALF_LEN = 0.775;
const SKI_DECK_HEIGHT = 0.04;

export function resolveSkierVariant(variant: string | undefined): SkierVariant {
  for (let i = 0; i < SKIER_VARIANTS.length; i++) {
    if (SKIER_VARIANTS[i] === variant) {
      return SKIER_VARIANTS[i]!;
    }
  }
  return 'fox';
}

function makePart(
  geometry: THREE.BufferGeometry,
  color: THREE.ColorRepresentation,
  t: PartTransformOptions = {},
): ColoredGeometryPart {
  return {
    geometry,
    color,
    tx: t.tx,
    ty: t.ty,
    tz: t.tz,
    rx: t.rx,
    ry: t.ry,
    rz: t.rz,
    sx: t.sx,
    sy: t.sy,
    sz: t.sz,
  };
}

function createBoxPart(
  w: number,
  h: number,
  d: number,
  color: THREE.ColorRepresentation,
  t: PartTransformOptions = {},
): ColoredGeometryPart {
  return makePart(new THREE.BoxGeometry(w, h, d), color, t);
}

function createCylinderPart(
  rTop: number,
  rBot: number,
  h: number,
  radialSegs: number,
  color: THREE.ColorRepresentation,
  t: PartTransformOptions = {},
): ColoredGeometryPart {
  return makePart(
    new THREE.CylinderGeometry(Math.max(0.005, rTop), Math.max(0.005, rBot), h, radialSegs),
    color,
    t,
  );
}

function createConePart(
  radius: number,
  h: number,
  radialSegs: number,
  color: THREE.ColorRepresentation,
  t: PartTransformOptions = {},
): ColoredGeometryPart {
  return createCylinderPart(0.006, radius, h, radialSegs, color, t);
}

function createSpherePart(
  radius: number,
  wSegs: number,
  hSegs: number,
  color: THREE.ColorRepresentation,
  t: PartTransformOptions = {},
): ColoredGeometryPart {
  return makePart(new THREE.SphereGeometry(radius, wSegs, hSegs), color, t);
}

function createIcoPart(
  radius: number,
  detail: number,
  color: THREE.ColorRepresentation,
  t: PartTransformOptions = {},
): ColoredGeometryPart {
  return makePart(new THREE.IcosahedronGeometry(radius, detail), color, t);
}

function createTorusPart(
  radius: number,
  tube: number,
  radialSegs: number,
  tubularSegs: number,
  color: THREE.ColorRepresentation,
  t: PartTransformOptions = {},
): ColoredGeometryPart {
  return makePart(new THREE.TorusGeometry(radius, tube, radialSegs, tubularSegs), color, t);
}

function createTaperedBoxPart(
  wBot: number,
  dBot: number,
  wTop: number,
  dTop: number,
  h: number,
  color: THREE.ColorRepresentation,
  t: PartTransformOptions = {},
): ColoredGeometryPart {
  const halfH = h * 0.5;
  return makePart(buildTaperedPostGeometry(wBot, dBot, wTop, dTop, -halfH, halfH), color, t);
}

function pushOutwardTri(
  positions: number[],
  a: Vec3,
  b: Vec3,
  c: Vec3,
  centroid: Vec3,
): void {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;

  if (nx * nx + ny * ny + nz * nz <= 1e-16) {
    return;
  }

  const mx = (a[0] + b[0] + c[0]) / 3 - centroid[0];
  const my = (a[1] + b[1] + c[1]) / 3 - centroid[1];
  const mz = (a[2] + b[2] + c[2]) / 3 - centroid[2];

  if (nx * mx + ny * my + nz * mz >= 0) {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  } else {
    positions.push(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2]);
  }
}

function pushOutwardQuad(
  positions: number[],
  a: Vec3,
  b: Vec3,
  c: Vec3,
  d: Vec3,
  centroid: Vec3,
): void {
  pushOutwardTri(positions, a, b, c, centroid);
  pushOutwardTri(positions, a, c, d, centroid);
}

function subVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function addVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function normVec3(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len <= 1e-7) return [0, 1, 0];
  return [v[0] / len, v[1] / len, v[2] / len];
}

function crossVec3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dotVec3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function buildClosedPositionsGeometry(positions: number[]): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a closed swept 3D tube along `points` with varying `radii` and rounded end caps.
 */
function createSweptTubePart(
  points: readonly Vec3[],
  radii: readonly number[],
  radialSegs: number,
  color: THREE.ColorRepresentation,
  t: PartTransformOptions = {},
): ColoredGeometryPart {
  const count = points.length;
  const tangents: Vec3[] = [];
  for (let i = 0; i < count; i++) {
    if (i === 0) {
      tangents.push(normVec3(subVec3(points[1]!, points[0]!)));
    } else if (i === count - 1) {
      tangents.push(normVec3(subVec3(points[count - 1]!, points[count - 2]!)));
    } else {
      const tPrev = normVec3(subVec3(points[i]!, points[i - 1]!));
      const tNext = normVec3(subVec3(points[i + 1]!, points[i]!));
      const sum = addVec3(tPrev, tNext);
      tangents.push(
        dotVec3(sum, sum) > 1e-6
          ? normVec3(sum)
          : normVec3(subVec3(points[i + 1]!, points[i - 1]!)),
      );
    }
  }

  const rings: Vec3[][] = [];
  let prevNormal: Vec3 = [0, 1, 0];

  for (let i = 0; i < count; i++) {
    const tan = tangents[i]!;
    let n: Vec3;
    if (i === 0) {
      const ref: Vec3 = Math.abs(tan[1]) < 0.85 ? [0, 1, 0] : [1, 0, 0];
      const bin = normVec3(crossVec3(tan, ref));
      n = normVec3(crossVec3(bin, tan));
    } else {
      const d = dotVec3(prevNormal, tan);
      const proj: Vec3 = [
        prevNormal[0] - tan[0] * d,
        prevNormal[1] - tan[1] * d,
        prevNormal[2] - tan[2] * d,
      ];
      if (dotVec3(proj, proj) < 1e-6) {
        const ref: Vec3 = Math.abs(tan[1]) < 0.85 ? [0, 1, 0] : [1, 0, 0];
        const bin = normVec3(crossVec3(tan, ref));
        n = normVec3(crossVec3(bin, tan));
      } else {
        n = normVec3(proj);
      }
    }
    prevNormal = n;
    const b = normVec3(crossVec3(tan, n));
    const r = Math.max(0.005, radii[i]!);
    const p = points[i]!;
    const ring: Vec3[] = [];
    for (let k = 0; k < radialSegs; k++) {
      const ang = (k / radialSegs) * Math.PI * 2;
      const ca = Math.cos(ang) * r;
      const sa = Math.sin(ang) * r;
      ring.push([
        p[0] + n[0] * ca + b[0] * sa,
        p[1] + n[1] * ca + b[1] * sa,
        p[2] + n[2] * ca + b[2] * sa,
      ]);
    }
    rings.push(ring);
  }

  const positions: number[] = [];
  for (let i = 0; i < count - 1; i++) {
    const p0 = points[i]!;
    const p1 = points[i + 1]!;
    const segCentroid: Vec3 = [
      (p0[0] + p1[0]) * 0.5,
      (p0[1] + p1[1]) * 0.5,
      (p0[2] + p1[2]) * 0.5,
    ];
    const r0 = rings[i]!;
    const r1 = rings[i + 1]!;
    for (let k = 0; k < radialSegs; k++) {
      const kn = (k + 1) % radialSegs;
      pushOutwardQuad(positions, r0[k]!, r0[kn]!, r1[kn]!, r1[k]!, segCentroid);
    }
  }

  // Rounded start & end caps
  const startP = points[0]!;
  const startTan = tangents[0]!;
  const startExt = Math.min(radii[0]! * 0.45, 0.02);
  const startApex: Vec3 = [
    startP[0] - startTan[0] * startExt,
    startP[1] - startTan[1] * startExt,
    startP[2] - startTan[2] * startExt,
  ];
  const startRing = rings[0]!;
  for (let k = 0; k < radialSegs; k++) {
    const kn = (k + 1) % radialSegs;
    pushOutwardTri(positions, startApex, startRing[kn]!, startRing[k]!, startP);
  }

  const endIdx = count - 1;
  const endP = points[endIdx]!;
  const endTan = tangents[endIdx]!;
  const endExt = Math.min(radii[endIdx]! * 0.45, 0.02);
  const endApex: Vec3 = [
    endP[0] + endTan[0] * endExt,
    endP[1] + endTan[1] * endExt,
    endP[2] + endTan[2] * endExt,
  ];
  const endRing = rings[endIdx]!;
  for (let k = 0; k < radialSegs; k++) {
    const kn = (k + 1) % radialSegs;
    pushOutwardTri(positions, endApex, endRing[k]!, endRing[kn]!, endP);
  }

  return makePart(buildClosedPositionsGeometry(positions), color, t);
}

/**
 * Builds a closed swept flat scarf/cape ribbon along `points` with outward CCW winding.
 */
function createSweptRibbonPart(
  points: readonly Vec3[],
  halfWidths: readonly number[],
  halfThickness: number,
  widthAxisHint: Vec3,
  color: THREE.ColorRepresentation,
  t: PartTransformOptions = {},
): ColoredGeometryPart {
  const count = points.length;
  const rings: Array<[Vec3, Vec3, Vec3, Vec3]> = [];

  for (let i = 0; i < count; i++) {
    const tan =
      i === 0
        ? normVec3(subVec3(points[1]!, points[0]!))
        : i === count - 1
          ? normVec3(subVec3(points[count - 1]!, points[count - 2]!))
          : normVec3(subVec3(points[i + 1]!, points[i - 1]!));

    const d = dotVec3(widthAxisHint, tan);
    let wDir: Vec3 = [
      widthAxisHint[0] - tan[0] * d,
      widthAxisHint[1] - tan[1] * d,
      widthAxisHint[2] - tan[2] * d,
    ];
    if (dotVec3(wDir, wDir) < 1e-6) {
      wDir = [0, 1, 0];
    } else {
      wDir = normVec3(wDir);
    }
    const thickDir = normVec3(crossVec3(tan, wDir));
    const hw = Math.max(0.008, halfWidths[i]!);
    const ht = Math.max(0.006, halfThickness);
    const p = points[i]!;

    const p0: Vec3 = [
      p[0] + wDir[0] * hw + thickDir[0] * ht,
      p[1] + wDir[1] * hw + thickDir[1] * ht,
      p[2] + wDir[2] * hw + thickDir[2] * ht,
    ];
    const p1: Vec3 = [
      p[0] - wDir[0] * hw + thickDir[0] * ht,
      p[1] - wDir[1] * hw + thickDir[1] * ht,
      p[2] - wDir[2] * hw + thickDir[2] * ht,
    ];
    const p2: Vec3 = [
      p[0] - wDir[0] * hw - thickDir[0] * ht,
      p[1] - wDir[1] * hw - thickDir[1] * ht,
      p[2] - wDir[2] * hw - thickDir[2] * ht,
    ];
    const p3: Vec3 = [
      p[0] + wDir[0] * hw - thickDir[0] * ht,
      p[1] + wDir[1] * hw - thickDir[1] * ht,
      p[2] + wDir[2] * hw - thickDir[2] * ht,
    ];
    rings.push([p0, p1, p2, p3]);
  }

  const positions: number[] = [];
  for (let i = 0; i < count - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const segCentroid: Vec3 = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5];
    const r0 = rings[i]!;
    const r1 = rings[i + 1]!;
    for (let k = 0; k < 4; k++) {
      const kn = (k + 1) % 4;
      pushOutwardQuad(positions, r0[k]!, r0[kn]!, r1[kn]!, r1[k]!, segCentroid);
    }
  }

  const startCentroid: Vec3 = [
    (points[0]![0] + points[1]![0]) * 0.5,
    (points[0]![1] + points[1]![1]) * 0.5,
    (points[0]![2] + points[1]![2]) * 0.5,
  ];
  const sr = rings[0]!;
  pushOutwardQuad(positions, sr[3], sr[2], sr[1], sr[0], startCentroid);

  const endIdx = count - 1;
  const endCentroid: Vec3 = [
    (points[endIdx - 1]![0] + points[endIdx]![0]) * 0.5,
    (points[endIdx - 1]![1] + points[endIdx]![1]) * 0.5,
    (points[endIdx - 1]![2] + points[endIdx]![2]) * 0.5,
  ];
  const er = rings[endIdx]!;
  pushOutwardQuad(positions, er[0], er[1], er[2], er[3], endCentroid);

  return makePart(buildClosedPositionsGeometry(positions), color, t);
}

interface CapeStation {
  readonly x: number;
  readonly yTop: number;
  readonly yBot: number;
  readonly z: number;
  readonly halfThick: number;
}

/**
 * Builds a closed vertical billowing cape panel across stations with custom top/bottom silhouettes.
 */
function createBillowingCapePart(
  stations: readonly CapeStation[],
  color: THREE.ColorRepresentation,
): ColoredGeometryPart {
  const rings: Array<[Vec3, Vec3, Vec3, Vec3]> = [];
  const centers: Vec3[] = [];

  for (let i = 0; i < stations.length; i++) {
    const st = stations[i]!;
    const ht = st.halfThick;
    rings.push([
      [st.x, st.yTop, st.z - ht],
      [st.x, st.yBot, st.z - ht],
      [st.x, st.yBot, st.z + ht],
      [st.x, st.yTop, st.z + ht],
    ]);
    centers.push([st.x, (st.yTop + st.yBot) * 0.5, st.z]);
  }

  const positions: number[] = [];
  for (let i = 0; i < stations.length - 1; i++) {
    const c0 = centers[i]!;
    const c1 = centers[i + 1]!;
    const segCentroid: Vec3 = [(c0[0] + c1[0]) * 0.5, (c0[1] + c1[1]) * 0.5, (c0[2] + c1[2]) * 0.5];
    const r0 = rings[i]!;
    const r1 = rings[i + 1]!;
    for (let k = 0; k < 4; k++) {
      const kn = (k + 1) % 4;
      pushOutwardQuad(positions, r0[k]!, r0[kn]!, r1[kn]!, r1[k]!, segCentroid);
    }
  }

  const sr = rings[0]!;
  const startCent: Vec3 = [
    (centers[0]![0] + centers[1]![0]) * 0.5,
    (centers[0]![1] + centers[1]![1]) * 0.5,
    (centers[0]![2] + centers[1]![2]) * 0.5,
  ];
  pushOutwardQuad(positions, sr[3], sr[2], sr[1], sr[0], startCent);

  const last = stations.length - 1;
  const er = rings[last]!;
  const endCent: Vec3 = [
    (centers[last - 1]![0] + centers[last]![0]) * 0.5,
    (centers[last - 1]![1] + centers[last]![1]) * 0.5,
    (centers[last - 1]![2] + centers[last]![2]) * 0.5,
  ];
  pushOutwardQuad(positions, er[0], er[1], er[2], er[3], endCent);

  return makePart(buildClosedPositionsGeometry(positions), color);
}

interface SkiStyleSpec {
  readonly baseColor: string;
  readonly tipColor: string;
  readonly stripeColor: string;
  readonly bindingColor: string;
  readonly trimColor: string;
  readonly width?: number;
  readonly stripePattern: 'chevron' | 'woodGrain' | 'racing' | 'folkDiamond' | 'brassCap';
}

function buildSkiGeometry(
  style: SkiStyleSpec,
  side: 'L' | 'R',
  label: string,
): THREE.BufferGeometry {
  const width = style.width ?? 0.14;
  const sign = side === 'L' ? -1 : 1;
  const parts: ColoredGeometryPart[] = [];

  // Flat runner plank strictly grounded at y = 0 spanning z in [-0.775, +0.775]
  parts.push(
    createBoxPart(width, SKI_DECK_HEIGHT, SKI_FLAT_HALF_LEN * 2, style.baseColor, {
      ty: SKI_DECK_HEIGHT * 0.5,
    }),
  );

  // Curved multi-segment upturned ski tip extending forward from z = -0.755 to z = -0.975 with y > 0
  const tipSegments: ReadonlyArray<readonly [number, number, number, number, number]> = [
    // [tz, ty, lenZ, widthScale, rx]
    [-0.805, 0.036, 0.11, 0.96, 0.24],
    [-0.885, 0.072, 0.11, 0.84, 0.52],
    [-0.955, 0.128, 0.10, 0.62, 0.78],
  ];
  for (let i = 0; i < tipSegments.length; i++) {
    const [tz, ty, lenZ, wScale, rx] = tipSegments[i]!;
    parts.push(
      createTaperedBoxPart(
        width * wScale,
        lenZ,
        width * Math.max(0.35, wScale - 0.14),
        lenZ * 0.85,
        0.032,
        i === tipSegments.length - 1 ? style.tipColor : style.baseColor,
        { ty, tz, rx },
      ),
    );
  }

  // Stylized ski binding assembly (centered near z = +0.02)
  parts.push(
    createBoxPart(width + 0.015, 0.065, 0.24, style.bindingColor, {
      ty: SKI_DECK_HEIGHT + 0.032,
      tz: 0.02,
    }),
    createBoxPart(width + 0.022, 0.025, 0.07, style.trimColor, {
      ty: SKI_DECK_HEIGHT + 0.068,
      tz: -0.05,
    }),
    createBoxPart(width + 0.02, 0.04, 0.05, style.trimColor, {
      ty: SKI_DECK_HEIGHT + 0.06,
      tz: 0.11,
    }),
  );

  // Decorative folk deck inlays sitting cleanly above the ski deck (no coplanar z-fighting)
  const inlayY = SKI_DECK_HEIGHT + 0.003;
  switch (style.stripePattern) {
    case 'chevron': {
      parts.push(
        createBoxPart(width * 0.56, 0.008, 1.38, style.stripeColor, {
          ty: inlayY,
          tz: -0.01,
        }),
      );
      for (const zOff of [-0.52, -0.32, 0.34, 0.54]) {
        parts.push(
          createBoxPart(width * 0.42, 0.01, 0.065, style.trimColor, {
            ty: inlayY + 0.002,
            tz: zOff,
            ry: sign * 0.48,
          }),
        );
      }
      break;
    }
    case 'woodGrain': {
      parts.push(
        createBoxPart(width * 0.26, 0.008, 1.44, style.stripeColor, {
          ty: inlayY,
          tx: sign * width * 0.14,
        }),
        createBoxPart(width * 0.18, 0.008, 1.36, style.trimColor, {
          ty: inlayY,
          tx: -sign * width * 0.18,
        }),
      );
      break;
    }
    case 'racing': {
      parts.push(
        createBoxPart(width * 0.32, 0.008, 1.44, style.stripeColor, { ty: inlayY }),
        createBoxPart(width * 0.14, 0.009, 1.36, style.trimColor, {
          ty: inlayY + 0.001,
          tx: sign * width * 0.24,
        }),
      );
      break;
    }
    case 'folkDiamond': {
      parts.push(createBoxPart(width * 0.52, 0.008, 1.4, style.stripeColor, { ty: inlayY }));
      for (const zOff of [-0.54, -0.34, 0.36, 0.56]) {
        parts.push(
          createBoxPart(width * 0.42, 0.01, 0.07, style.trimColor, {
            ty: inlayY + 0.002,
            tz: zOff,
            ry: Math.PI * 0.25,
          }),
        );
      }
      break;
    }
    case 'brassCap': {
      parts.push(
        createBoxPart(width * 0.46, 0.008, 1.24, style.stripeColor, { ty: inlayY }),
        createBoxPart(width + 0.006, 0.044, 0.09, style.tipColor, {
          ty: 0.022,
          tz: 0.73,
        }),
        createBoxPart(width * 0.8, 0.012, 0.04, style.trimColor, {
          ty: inlayY + 0.003,
          tz: -0.62,
        }),
      );
      break;
    }
  }

  return buildMergedColoredGeometry(parts, label, true);
}

function appendClassicSkiPole(
  parts: ColoredGeometryPart[],
  sign: number,
  shaftColor: string,
  gripColor: string,
  basketColor: string,
): void {
  // Shaft angled back-downward cleanly through hand grip at (sign * 0.12, -0.38, -0.05)
  const tiltRx = -0.64;
  parts.push(
    createCylinderPart(0.017, 0.015, 0.9, 6, shaftColor, {
      tx: sign * 0.145,
      ty: -0.61,
      tz: 0.18,
      rx: tiltRx,
      rz: sign * 0.06,
    }),
    createCylinderPart(0.026, 0.024, 0.13, 8, gripColor, {
      tx: sign * 0.12,
      ty: -0.365,
      tz: -0.065,
      rx: tiltRx,
      rz: sign * 0.06,
    }),
    createCylinderPart(0.058, 0.058, 0.022, 8, basketColor, {
      tx: sign * 0.165,
      ty: -0.84,
      tz: 0.41,
      rx: tiltRx,
      rz: sign * 0.06,
    }),
  );
}

function appendStandardBootAndLeg(
  parts: ColoredGeometryPart[],
  sign: number,
  pantsColor: string,
  kneeTrimColor: string,
  bootColor: string,
  cuffColor: string,
  legWidth = 0.18,
): void {
  parts.push(
    createTaperedBoxPart(legWidth * 0.92, 0.2, legWidth, 0.21, 0.26, pantsColor, {
      tx: sign * 0.025,
      ty: -0.13,
    }),
    createBoxPart(legWidth * 0.96, 0.06, 0.215, kneeTrimColor, {
      tx: sign * 0.032,
      ty: -0.2,
    }),
    createBoxPart(legWidth * 0.95, 0.05, 0.22, cuffColor, {
      tx: sign * 0.045,
      ty: -0.26,
      tz: -0.01,
    }),
    createTaperedBoxPart(legWidth * 0.9, 0.27, legWidth * 0.85, 0.22, 0.16, bootColor, {
      tx: sign * 0.05,
      ty: -0.355,
      tz: -0.025,
    }),
    createBoxPart(legWidth * 0.86, 0.055, 0.08, bootColor, {
      tx: sign * 0.05,
      ty: -0.405,
      tz: -0.15,
    }),
  );
}

// ============================================================================
// 1. FOX (Skier Fox: Slate-blue Fair Isle sweater, ochre scarf, goggles, bushy tail)
// ============================================================================
function buildFoxCharacter(palette: readonly string[]): SkierCharacterGeometries {
  const jacket = palette[0] ?? DEFAULT_PALETTES.fox[0];
  const terracotta = palette[1] ?? DEFAULT_PALETTES.fox[1];
  const ochre = palette[2] ?? DEFAULT_PALETTES.fox[2];
  const skiTeal = palette[3] ?? DEFAULT_PALETTES.fox[3];
  const cream = '#f4ede0';
  const darkCharcoal = '#1e252d';
  const darkFur = '#9e411a';
  const goggleCyan = '#5ec0da';

  const makeSki = (side: 'L' | 'R') =>
    buildSkiGeometry(
      {
        baseColor: skiTeal,
        tipColor: terracotta,
        stripeColor: terracotta,
        bindingColor: darkCharcoal,
        trimColor: ochre,
        stripePattern: 'chevron',
      },
      side,
      `SkierFoxSkiGeo_${side}`,
    );

  const makeLeg = (side: 'L' | 'R') => {
    const sign = side === 'L' ? -1 : 1;
    const parts: ColoredGeometryPart[] = [];
    appendStandardBootAndLeg(parts, sign, terracotta, darkFur, darkCharcoal, '#343f4b', 0.175);
    return buildMergedColoredGeometry(parts, `SkierFoxLegGeo_${side}`, true);
  };

  // Upper body: Fair Isle jacket + wrapped ochre scarf collar (tail & scarf ribbon are articulated chains)
  const upperParts: ColoredGeometryPart[] = [
    createTaperedBoxPart(0.48, 0.34, 0.52, 0.34, 0.64, jacket, { ty: 0.35 }),
    // Fair Isle chest band & Nordic trim stripes
    createBoxPart(0.535, 0.16, 0.355, terracotta, { ty: 0.42 }),
    createBoxPart(0.54, 0.032, 0.36, cream, { ty: 0.51 }),
    createBoxPart(0.54, 0.032, 0.36, ochre, { ty: 0.33 }),
    createBoxPart(0.5, 0.04, 0.355, terracotta, { ty: 0.08 }),
    createBoxPart(0.505, 0.024, 0.36, ochre, { ty: 0.115 }),
    // Jacket front zip & Fair Isle diamonds on chest
    createBoxPart(0.036, 0.54, 0.02, darkCharcoal, { ty: 0.33, tz: -0.178 }),
    createBoxPart(0.06, 0.06, 0.018, cream, { tx: -0.14, ty: 0.42, tz: -0.18, rz: Math.PI * 0.25 }),
    createBoxPart(0.06, 0.06, 0.018, cream, { tx: 0.14, ty: 0.42, tz: -0.18, rz: Math.PI * 0.25 }),
    // Wrapped golden-ochre scarf collar + short shoulder bridge (z <= 0.21)
    createTorusPart(0.185, 0.062, 7, 14, ochre, { ty: 0.695, tz: -0.01, rx: Math.PI * 0.5, sy: 0.85 }),
    createBoxPart(0.16, 0.11, 0.06, ochre, { tx: -0.11, ty: 0.62, tz: -0.175, rz: 0.22 }),
    createSweptRibbonPart(
      [
        [-0.14, 0.695, 0.11],
        [-0.27, 0.69, 0.16],
      ],
      [0.068, 0.068],
      0.016,
      [0.35, 0.94, 0],
      ochre,
    ),
  ];

  // Articulated 3-segment bushy fox tail streaming straight back (+Z), low below backpack
  const foxTail: SkierAnimatedSegmentDef[] = [
    {
      id: 'SkierFoxTail_0',
      pivot: [0, 0.12, 0.15],
      geo: buildMergedColoredGeometry(
        [
          createSweptTubePart(
            [
              [0, 0, 0],
              [0, 0.015, 0.12],
              [0, 0.032, 0.24],
            ],
            [0.068, 0.102, 0.124],
            8,
            terracotta,
          ),
        ],
        'SkierFoxTailGeo_0',
        true,
      ),
    },
    {
      id: 'SkierFoxTail_1',
      pivot: [0, 0.03, 0.22],
      geo: buildMergedColoredGeometry(
        [
          createSweptTubePart(
            [
              [0, -0.005, -0.035],
              [0, 0.025, 0.12],
              [0, 0.042, 0.27],
            ],
            [0.118, 0.136, 0.12],
            8,
            terracotta,
          ),
        ],
        'SkierFoxTailGeo_1',
        true,
      ),
    },
    {
      id: 'SkierFoxTail_2',
      pivot: [0, 0.04, 0.25],
      geo: buildMergedColoredGeometry(
        [
          createSweptTubePart(
            [
              [0, -0.005, -0.035],
              [0, 0.004, 0.03],
            ],
            [0.118, 0.118],
            8,
            terracotta,
          ),
          createSweptTubePart(
            [
              [0, 0.002, 0.01],
              [0, 0.012, 0.13],
              [0, 0.008, 0.25],
            ],
            [0.118, 0.088, 0.028],
            8,
            cream,
          ),
        ],
        'SkierFoxTailGeo_2',
        true,
      ),
    },
  ];

  // Articulated 4-segment golden-ochre scarf ribbon extending straight back (+Z) past left shoulder
  const foxScarf: SkierAnimatedSegmentDef[] = [
    {
      id: 'SkierFoxScarf_0',
      pivot: [-0.26, 0.69, 0.16],
      geo: buildMergedColoredGeometry(
        [
          createSweptRibbonPart(
            [
              [0, 0, -0.02],
              [-0.05, 0, 0.09],
              [-0.09, 0, 0.2],
            ],
            [0.068, 0.066, 0.064],
            0.015,
            [0.55, 0.84, 0],
            ochre,
          ),
        ],
        'SkierFoxScarfGeo_0',
        true,
      ),
    },
    {
      id: 'SkierFoxScarf_1',
      pivot: [-0.085, 0, 0.185],
      geo: buildMergedColoredGeometry(
        [
          createSweptRibbonPart(
            [
              [0, 0, -0.03],
              [0, 0, 0.1],
              [0, 0, 0.22],
            ],
            [0.064, 0.062, 0.058],
            0.015,
            [0.55, 0.84, 0],
            ochre,
          ),
        ],
        'SkierFoxScarfGeo_1',
        true,
      ),
    },
    {
      id: 'SkierFoxScarf_2',
      pivot: [0, 0, 0.2],
      geo: buildMergedColoredGeometry(
        [
          createSweptRibbonPart(
            [
              [0, 0, -0.03],
              [0, 0, 0.1],
              [0, 0, 0.22],
            ],
            [0.058, 0.054, 0.05],
            0.014,
            [0.55, 0.84, 0],
            ochre,
          ),
        ],
        'SkierFoxScarfGeo_2',
        true,
      ),
    },
    {
      id: 'SkierFoxScarf_3',
      pivot: [0, 0, 0.2],
      geo: buildMergedColoredGeometry(
        [
          createSweptRibbonPart(
            [
              [0, 0, -0.03],
              [0, 0, 0.09],
              [0, 0, 0.19],
            ],
            [0.05, 0.044, 0.038],
            0.014,
            [0.55, 0.84, 0],
            ochre,
          ),
          createBoxPart(0.055, 0.075, 0.035, darkFur, {
            tx: 0,
            ty: 0,
            tz: 0.185,
            rz: 0.35,
          }),
        ],
        'SkierFoxScarfGeo_3',
        true,
      ),
    },
  ];

  // Head: Fox snout, cream cheek tufts, tall dark-tipped ears, wrap-around cyan ski goggles
  const headParts: ColoredGeometryPart[] = [
    createIcoPart(0.205, 1, terracotta, { ty: 0.22, sx: 1.05, sy: 0.95 }),
    // Cream cheek tufts & chin
    createSpherePart(0.115, 8, 6, cream, { tx: -0.135, ty: 0.15, tz: -0.09, sx: 1.0, sy: 0.72, sz: 0.9 }),
    createSpherePart(0.115, 8, 6, cream, { tx: 0.135, ty: 0.15, tz: -0.09, sx: 1.0, sy: 0.72, sz: 0.9 }),
    createTaperedBoxPart(0.15, 0.14, 0.19, 0.14, 0.1, cream, { ty: 0.125, tz: -0.175 }),
    // Tapered fox snout + dark nose
    createTaperedBoxPart(0.14, 0.13, 0.068, 0.072, 0.19, terracotta, {
      ty: 0.165,
      tz: -0.24,
      rx: -Math.PI * 0.5,
    }),
    createTaperedBoxPart(0.11, 0.05, 0.055, 0.04, 0.17, cream, {
      ty: 0.135,
      tz: -0.235,
      rx: -Math.PI * 0.5,
    }),
    createSpherePart(0.036, 7, 5, darkCharcoal, { ty: 0.172, tz: -0.345 }),
    // Tall pointed triangular fox ears with cream inner face & dark tips (z <= 0.10)
    createConePart(0.082, 0.19, 6, terracotta, { tx: -0.125, ty: 0.44, tz: 0.0, rz: 0.22 }),
    createConePart(0.082, 0.19, 6, terracotta, { tx: 0.125, ty: 0.44, tz: 0.0, rz: -0.22 }),
    createConePart(0.048, 0.12, 5, cream, { tx: -0.122, ty: 0.425, tz: -0.034, rz: 0.22 }),
    createConePart(0.048, 0.12, 5, cream, { tx: 0.122, ty: 0.425, tz: -0.034, rz: -0.22 }),
    createConePart(0.042, 0.075, 6, darkCharcoal, { tx: -0.144, ty: 0.52, tz: 0.0, rz: 0.22 }),
    createConePart(0.042, 0.075, 6, darkCharcoal, { tx: 0.144, ty: 0.52, tz: 0.0, rz: -0.22 }),
    // Ski goggles + wrap-around strap (back strap z <= 0.21)
    createTorusPart(0.202, 0.022, 6, 14, darkCharcoal, { ty: 0.255, tz: -0.005, rx: Math.PI * 0.5 }),
    createBoxPart(0.32, 0.11, 0.085, darkCharcoal, { ty: 0.255, tz: -0.195 }),
    createBoxPart(0.115, 0.075, 0.036, goggleCyan, { tx: -0.078, ty: 0.255, tz: -0.23, ry: 0.1 }),
    createBoxPart(0.115, 0.075, 0.036, goggleCyan, { tx: 0.078, ty: 0.255, tz: -0.23, ry: -0.1 }),
    createBoxPart(0.045, 0.038, 0.036, darkCharcoal, { ty: 0.26, tz: -0.235 }),
  ];

  const makeArm = (side: 'L' | 'R') => {
    const sign = side === 'L' ? -1 : 1;
    const parts: ColoredGeometryPart[] = [
      createSpherePart(0.085, 8, 6, jacket, { tx: -sign * 0.04, ty: -0.01 }),
      createCylinderPart(0.075, 0.068, 0.34, 8, jacket, {
        tx: sign * 0.045,
        ty: -0.17,
        tz: -0.02,
        rz: sign * 0.26,
        rx: 0.12,
      }),
      createCylinderPart(0.078, 0.074, 0.055, 8, terracotta, {
        tx: sign * 0.095,
        ty: -0.31,
        tz: -0.04,
        rz: sign * 0.26,
        rx: 0.12,
      }),
      createSpherePart(0.074, 8, 6, darkCharcoal, {
        tx: sign * 0.12,
        ty: -0.38,
        tz: -0.05,
        sy: 1.15,
      }),
    ];
    appendClassicSkiPole(parts, sign, darkCharcoal, ochre, darkCharcoal);
    return buildMergedColoredGeometry(parts, `SkierFoxArmGeo_${side}`, true);
  };

  return {
    leftSkiGeo: makeSki('L'),
    rightSkiGeo: makeSki('R'),
    leftLegGeo: makeLeg('L'),
    rightLegGeo: makeLeg('R'),
    upperBodyGeo: buildMergedColoredGeometry(upperParts, 'SkierFoxUpperBodyGeo', true),
    headGeo: buildMergedColoredGeometry(headParts, 'SkierFoxHeadGeo', true),
    leftArmGeo: makeArm('L'),
    rightArmGeo: makeArm('R'),
    animated: {
      foxTail,
      foxScarf,
    },
  };
}

// ============================================================================
// 2. BADGER (Skier Badger: Nordic knit sweater, pom-pom cap, leather satchel, glowing lantern staff)
// ============================================================================
function buildBadgerCharacter(palette: readonly string[]): SkierCharacterGeometries {
  const cream = palette[0] ?? DEFAULT_PALETTES.badger[0];
  const taupe = palette[1] ?? DEFAULT_PALETTES.badger[1];
  const crimson = palette[2] ?? DEFAULT_PALETTES.badger[2];
  const wood = palette[3] ?? DEFAULT_PALETTES.badger[3];
  const darkBadger = '#1f2428';
  const whiteBlaze = '#f6f1e6';
  const leather = '#563721';
  const leatherDark = '#3a2415';
  const brass = '#c99c52';
  const darkWood = '#694223';
  const iron = '#262b31';
  const lanternCore = '#ffcf5c';
  const lanternInner = '#ff9824';

  const makeSki = (side: 'L' | 'R') =>
    buildSkiGeometry(
      {
        baseColor: wood,
        tipColor: wood,
        stripeColor: darkWood,
        bindingColor: leatherDark,
        trimColor: brass,
        width: 0.145,
        stripePattern: 'woodGrain',
      },
      side,
      `SkierBadgerSkiGeo_${side}`,
    );

  const makeLeg = (side: 'L' | 'R') => {
    const sign = side === 'L' ? -1 : 1;
    const parts: ColoredGeometryPart[] = [];
    appendStandardBootAndLeg(parts, sign, taupe, '#574d3e', leatherDark, wood, 0.195);
    return buildMergedColoredGeometry(parts, `SkierBadgerLegGeo_${side}`, true);
  };

  // Upper body: Cozy knit Nordic sweater + cross-body leather strap + hip courier satchel
  const upperParts: ColoredGeometryPart[] = [
    createTaperedBoxPart(0.56, 0.36, 0.56, 0.34, 0.64, cream, { ty: 0.35 }),
    // Crimson ribbed hem & collar
    createBoxPart(0.575, 0.08, 0.37, crimson, { ty: 0.075 }),
    createTorusPart(0.195, 0.055, 7, 14, crimson, { ty: 0.68, tz: -0.005, rx: Math.PI * 0.5, sy: 0.85 }),
    // Nordic snowflake/diamond chest & shoulder bands
    createBoxPart(0.575, 0.095, 0.365, crimson, { ty: 0.48 }),
    createBoxPart(0.58, 0.03, 0.37, cream, { ty: 0.48 }),
    createBoxPart(0.57, 0.032, 0.37, crimson, { ty: 0.34 }),
    createBoxPart(0.062, 0.062, 0.018, crimson, { tx: -0.15, ty: 0.41, tz: -0.185, rz: Math.PI * 0.25 }),
    createBoxPart(0.062, 0.062, 0.018, crimson, { tx: 0.0, ty: 0.41, tz: -0.185, rz: Math.PI * 0.25 }),
    createBoxPart(0.062, 0.062, 0.018, crimson, { tx: 0.15, ty: 0.41, tz: -0.185, rz: Math.PI * 0.25 }),
    // Cross-body dark leather strap (from left shoulder down to right hip satchel, z <= 0.195)
    createBoxPart(0.06, 0.66, 0.385, leather, { ty: 0.37, rz: -0.64 }),
    createBoxPart(0.045, 0.045, 0.025, brass, { tx: 0.08, ty: 0.31, tz: -0.192, rz: -0.64 }),
    // Sturdy courier satchel on right hip (low y = 0.13, outside x = 0.26, completely clear of backpack)
    createBoxPart(0.13, 0.22, 0.26, leather, { tx: 0.305, ty: 0.14, tz: 0.02, rz: -0.12 }),
    createTaperedBoxPart(0.145, 0.265, 0.14, 0.265, 0.12, leatherDark, {
      tx: 0.315,
      ty: 0.19,
      tz: 0.02,
      rz: -0.12,
    }),
    createBoxPart(0.025, 0.05, 0.05, brass, { tx: 0.385, ty: 0.14, tz: 0.02 }),
  ];

  // Head: Iconic black-and-white badger stripes + crimson/cream Nordic pom-pom cap + braided tassels
  const headParts: ColoredGeometryPart[] = [
    createSpherePart(0.22, 12, 9, whiteBlaze, { ty: 0.21, sx: 1.06, sy: 0.94 }),
    // Bold longitudinal charcoal-black badger eye stripes
    createBoxPart(0.088, 0.2, 0.25, darkBadger, { tx: -0.1, ty: 0.23, tz: -0.075, ry: -0.14 }),
    createBoxPart(0.088, 0.2, 0.25, darkBadger, { tx: 0.1, ty: 0.23, tz: -0.075, ry: 0.14 }),
    // Cheek white patches & gentle snout
    createSpherePart(0.095, 8, 6, whiteBlaze, { tx: -0.155, ty: 0.16, tz: -0.09 }),
    createSpherePart(0.095, 8, 6, whiteBlaze, { tx: 0.155, ty: 0.16, tz: -0.09 }),
    createTaperedBoxPart(0.15, 0.11, 0.095, 0.09, 0.15, whiteBlaze, {
      ty: 0.17,
      tz: -0.22,
      rx: -Math.PI * 0.5,
    }),
    createSpherePart(0.036, 7, 5, darkBadger, { ty: 0.18, tz: -0.295 }),
    createSpherePart(0.022, 6, 4, '#ffffff', { tx: -0.095, ty: 0.23, tz: -0.205 }),
    createSpherePart(0.022, 6, 4, '#ffffff', { tx: 0.095, ty: 0.23, tz: -0.205 }),
    createSpherePart(0.014, 6, 4, '#111418', { tx: -0.095, ty: 0.23, tz: -0.22 }),
    createSpherePart(0.014, 6, 4, '#111418', { tx: 0.095, ty: 0.23, tz: -0.22 }),
    // Rounded badger ears peeking from cap brim
    createSpherePart(0.062, 8, 6, darkBadger, { tx: -0.2, ty: 0.37, tz: -0.01, sz: 0.65 }),
    createSpherePart(0.062, 8, 6, darkBadger, { tx: 0.2, ty: 0.37, tz: -0.01, sz: 0.65 }),
    createSpherePart(0.034, 6, 4, cream, { tx: -0.2, ty: 0.37, tz: -0.035, sz: 0.55 }),
    createSpherePart(0.034, 6, 4, cream, { tx: 0.2, ty: 0.37, tz: -0.035, sz: 0.55 }),
    // Crimson & cream Nordic knit beanie (closed cap stack, z <= 0.21)
    createCylinderPart(0.225, 0.24, 0.075, 12, crimson, { ty: 0.31, tz: 0.01 }),
    createCylinderPart(0.185, 0.222, 0.09, 12, cream, { ty: 0.385, tz: 0.01 }),
    createCylinderPart(0.105, 0.18, 0.08, 12, crimson, { ty: 0.455, tz: 0.01 }),
    createIcoPart(0.072, 1, crimson, { ty: 0.525, tz: 0.01 }),
    // Side ear-flaps & braided tassels with crimson pom-pom tips
    createCylinderPart(0.03, 0.022, 0.18, 6, crimson, { tx: -0.225, ty: 0.19, tz: -0.02, rz: -0.1 }),
    createCylinderPart(0.03, 0.022, 0.18, 6, crimson, { tx: 0.225, ty: 0.19, tz: -0.02, rz: 0.1 }),
    createIcoPart(0.042, 0, crimson, { tx: -0.235, ty: 0.085, tz: -0.02 }),
    createIcoPart(0.042, 0, crimson, { tx: 0.235, ty: 0.085, tz: -0.02 }),
  ];

  // Left arm: cozy cream knit sleeve + crimson cuff + dark mitten (pole-free)
  const leftArmParts: ColoredGeometryPart[] = [
    createSpherePart(0.095, 8, 6, cream, { tx: 0.03, ty: -0.01 }),
    createCylinderPart(0.088, 0.078, 0.34, 8, cream, {
      tx: -0.045,
      ty: -0.17,
      tz: -0.02,
      rz: -0.26,
      rx: 0.12,
    }),
    createCylinderPart(0.084, 0.082, 0.06, 8, crimson, {
      tx: -0.095,
      ty: -0.31,
      tz: -0.04,
      rz: -0.26,
      rx: 0.12,
    }),
    createSpherePart(0.078, 8, 6, darkBadger, {
      tx: -0.12,
      ty: -0.38,
      tz: -0.05,
      sy: 1.15,
    }),
  ];

  // Right arm: knit sleeve + gnarled crooked wooden walking staff + hanging wrought-iron lantern
  const rightArmParts: ColoredGeometryPart[] = [
    createSpherePart(0.095, 8, 6, cream, { tx: -0.03, ty: -0.01 }),
    createCylinderPart(0.088, 0.078, 0.34, 8, cream, {
      tx: 0.045,
      ty: -0.17,
      tz: -0.02,
      rz: 0.26,
      rx: 0.12,
    }),
    createCylinderPart(0.084, 0.082, 0.06, 8, crimson, {
      tx: 0.095,
      ty: -0.31,
      tz: -0.04,
      rz: 0.26,
      rx: 0.12,
    }),
    createSpherePart(0.078, 8, 6, darkBadger, {
      tx: 0.12,
      ty: -0.38,
      tz: -0.05,
      sy: 1.15,
    }),
    // Gnarled crooked wooden walking staff passing right through hand (0.12, -0.38, -0.05)
    createSweptTubePart(
      [
        [0.14, -0.9, 0.02],
        [0.125, -0.66, -0.01],
        [0.12, -0.38, -0.05],
        [0.13, -0.08, -0.07],
        [0.14, 0.16, -0.09],
        [0.145, 0.27, -0.16],
        [0.145, 0.25, -0.25],
        [0.145, 0.17, -0.28],
      ],
      [0.02, 0.028, 0.032, 0.034, 0.032, 0.028, 0.024, 0.016],
      7,
      darkWood,
    ),
    // Branch knot nubs on staff
    createConePart(0.024, 0.08, 5, darkWood, { tx: 0.155, ty: -0.2, tz: -0.05, rz: -0.6 }),
    createConePart(0.022, 0.075, 5, darkWood, { tx: 0.11, ty: 0.04, tz: -0.08, rz: 0.55 }),
  ];

  // Articulated hanging iron lantern pivoted at crooked staff tip (0.145, 0.17, -0.28)
  const badgerLanternFrameParts: ColoredGeometryPart[] = [
    createCylinderPart(0.008, 0.008, 0.07, 5, iron, { ty: -0.035 }),
    createConePart(0.095, 0.075, 4, iron, { ty: -0.085, ry: Math.PI * 0.25 }),
    createBoxPart(0.13, 0.026, 0.13, iron, { ty: -0.24 }),
    createCylinderPart(0.011, 0.011, 0.13, 5, iron, { tx: -0.05, ty: -0.175, tz: 0.05 }),
    createCylinderPart(0.011, 0.011, 0.13, 5, iron, { tx: 0.05, ty: -0.175, tz: 0.05 }),
    createCylinderPart(0.011, 0.011, 0.13, 5, iron, { tx: -0.05, ty: -0.175, tz: -0.05 }),
    createCylinderPart(0.011, 0.011, 0.13, 5, iron, { tx: 0.05, ty: -0.175, tz: -0.05 }),
  ];

  // Unlit warm glowing amber lantern core (layered outer amber + bright golden flame band)
  const badgerLanternGlowParts: ColoredGeometryPart[] = [
    createCylinderPart(0.044, 0.044, 0.104, 8, lanternInner, { ty: -0.175 }),
    createCylinderPart(0.048, 0.048, 0.056, 8, lanternCore, { ty: -0.175 }),
  ];

  const badgerLantern: SkierAnimatedSegmentDef = {
    id: 'SkierBadgerLantern',
    pivot: [0.145, 0.17, -0.28],
    geo: buildMergedColoredGeometry(badgerLanternFrameParts, 'SkierBadgerLanternGeo', true),
    glowGeo: buildMergedColoredGeometry(
      badgerLanternGlowParts,
      'SkierBadgerRightArmGlowGeo',
      true,
    ),
    glowName: 'SkierRightArmGlow',
  };

  return {
    leftSkiGeo: makeSki('L'),
    rightSkiGeo: makeSki('R'),
    leftLegGeo: makeLeg('L'),
    rightLegGeo: makeLeg('R'),
    upperBodyGeo: buildMergedColoredGeometry(upperParts, 'SkierBadgerUpperBodyGeo', true),
    headGeo: buildMergedColoredGeometry(headParts, 'SkierBadgerHeadGeo', true),
    leftArmGeo: buildMergedColoredGeometry(leftArmParts, 'SkierBadgerLeftArmGeo', true),
    rightArmGeo: buildMergedColoredGeometry(rightArmParts, 'SkierBadgerRightArmGeo', true),
    animated: {
      badgerLantern,
    },
  };
}

// ============================================================================
// 3. JACKALOPE (Skier Jackalope: Lean mottled hare, ivory antlers, twin whipping crimson scarves, pole-free)
// ============================================================================
function buildJackalopeCharacter(palette: readonly string[]): SkierCharacterGeometries {
  const furBrown = palette[0] ?? DEFAULT_PALETTES.jackalope[0];
  const furDark = palette[1] ?? DEFAULT_PALETTES.jackalope[1];
  const crimson = palette[2] ?? DEFAULT_PALETTES.jackalope[2];
  const silverSki = palette[3] ?? DEFAULT_PALETTES.jackalope[3];
  const cream = '#ded0ba';
  const ivory = '#f3ead7';
  const innerEar = '#cfa08e';
  const slateEdge = '#5f6f82';
  const lensTint = '#96c5d8';

  const makeSki = (side: 'L' | 'R') =>
    buildSkiGeometry(
      {
        baseColor: silverSki,
        tipColor: silverSki,
        stripeColor: crimson,
        bindingColor: slateEdge,
        trimColor: slateEdge,
        width: 0.136,
        stripePattern: 'racing',
      },
      side,
      `SkierJackalopeSkiGeo_${side}`,
    );

  const makeLeg = (side: 'L' | 'R') => {
    const sign = side === 'L' ? -1 : 1;
    const parts: ColoredGeometryPart[] = [
      // Muscular upper hare haunch
      createSpherePart(0.115, 8, 6, furBrown, {
        tx: sign * 0.02,
        ty: -0.09,
        tz: 0.01,
        sx: 0.86,
        sy: 1.25,
        sz: 1.15,
      }),
      // Angled lower hock
      createCylinderPart(0.068, 0.054, 0.22, 8, furDark, {
        tx: sign * 0.04,
        ty: -0.25,
        tz: 0.03,
        rx: 0.26,
      }),
      // Slender hare hind-paw strapped to ski binding
      createTaperedBoxPart(0.13, 0.27, 0.11, 0.21, 0.11, furDark, {
        tx: sign * 0.045,
        ty: -0.375,
        tz: -0.035,
      }),
      createBoxPart(0.136, 0.04, 0.07, '#342c26', {
        tx: sign * 0.045,
        ty: -0.37,
        tz: -0.01,
      }),
    ];
    return buildMergedColoredGeometry(parts, `SkierJackalopeLegGeo_${side}`, true);
  };

  // Upper body: Lean mottled hare torso + cream belly + low cottontail (twin scarves are articulated chains)
  const upperParts: ColoredGeometryPart[] = [
    createTaperedBoxPart(0.4, 0.3, 0.42, 0.28, 0.63, furBrown, { ty: 0.345 }),
    createSpherePart(0.16, 8, 6, cream, { ty: 0.34, tz: -0.085, sx: 0.92, sy: 1.55, sz: 0.65 }),
    // Mottled darker brown dapple patches
    createIcoPart(0.085, 0, furDark, { tx: -0.14, ty: 0.26, tz: 0.08, sx: 0.85, sy: 1.15 }),
    createIcoPart(0.08, 0, furDark, { tx: 0.13, ty: 0.44, tz: 0.09, sx: 0.85, sy: 1.1 }),
    createIcoPart(0.075, 0, furDark, { tx: -0.12, ty: 0.5, tz: 0.07 }),
    // Fluffy round cottontail low at rump (y = 0.11, well below backpack)
    createSpherePart(0.098, 8, 6, '#f2ece1', { ty: 0.12, tz: 0.19 }),
    createSpherePart(0.068, 7, 5, cream, { ty: 0.11, tz: 0.15 }),
    // Wrapped crimson scarf collar + short shoulder bridge (z <= 0.21)
    createTorusPart(0.175, 0.056, 7, 14, crimson, { ty: 0.685, tz: -0.01, rx: Math.PI * 0.5, sy: 0.88 }),
    createSweptRibbonPart(
      [
        [-0.13, 0.685, 0.11],
        [-0.25, 0.68, 0.16],
      ],
      [0.066, 0.064],
      0.014,
      [0.35, 0.94, 0],
      crimson,
    ),
  ];

  // Articulated twin 4-segment crimson scarf ribbons streaming straight back (+Z) past left shoulder
  const jackalopeUpperScarf: SkierAnimatedSegmentDef[] = [
    {
      id: 'SkierJackalopeUpperScarf_0',
      pivot: [-0.24, 0.695, 0.16],
      geo: buildMergedColoredGeometry(
        [
          createSweptRibbonPart(
            [
              [0, 0, -0.02],
              [-0.06, 0.015, 0.1],
              [-0.11, 0.025, 0.22],
            ],
            [0.068, 0.064, 0.06],
            0.013,
            [0.6, 0.8, 0],
            crimson,
          ),
        ],
        'SkierJackalopeUpperScarfGeo_0',
        true,
      ),
    },
    {
      id: 'SkierJackalopeUpperScarf_1',
      pivot: [-0.105, 0.023, 0.205],
      geo: buildMergedColoredGeometry(
        [
          createSweptRibbonPart(
            [
              [0, 0, -0.03],
              [0, 0, 0.11],
              [0, 0, 0.24],
            ],
            [0.06, 0.056, 0.05],
            0.013,
            [0.6, 0.8, 0],
            crimson,
          ),
        ],
        'SkierJackalopeUpperScarfGeo_1',
        true,
      ),
    },
    {
      id: 'SkierJackalopeUpperScarf_2',
      pivot: [0, 0, 0.22],
      geo: buildMergedColoredGeometry(
        [
          createSweptRibbonPart(
            [
              [0, 0, -0.03],
              [0, 0, 0.11],
              [0, 0, 0.24],
            ],
            [0.05, 0.044, 0.036],
            0.013,
            [0.6, 0.8, 0],
            crimson,
          ),
        ],
        'SkierJackalopeUpperScarfGeo_2',
        true,
      ),
    },
    {
      id: 'SkierJackalopeUpperScarf_3',
      pivot: [0, 0, 0.22],
      geo: buildMergedColoredGeometry(
        [
          createSweptRibbonPart(
            [
              [0, 0, -0.03],
              [0, 0, 0.11],
              [0, 0, 0.23],
            ],
            [0.036, 0.028, 0.018],
            0.013,
            [0.6, 0.8, 0],
            crimson,
          ),
        ],
        'SkierJackalopeUpperScarfGeo_3',
        true,
      ),
    },
  ];

  const jackalopeLowerScarf: SkierAnimatedSegmentDef[] = [
    {
      id: 'SkierJackalopeLowerScarf_0',
      pivot: [-0.23, 0.645, 0.165],
      geo: buildMergedColoredGeometry(
        [
          createSweptRibbonPart(
            [
              [0, 0, -0.02],
              [-0.05, -0.01, 0.09],
              [-0.095, -0.018, 0.2],
            ],
            [0.06, 0.056, 0.052],
            0.012,
            [0.45, 0.89, 0],
            '#992731',
          ),
        ],
        'SkierJackalopeLowerScarfGeo_0',
        true,
      ),
    },
    {
      id: 'SkierJackalopeLowerScarf_1',
      pivot: [-0.09, -0.016, 0.185],
      geo: buildMergedColoredGeometry(
        [
          createSweptRibbonPart(
            [
              [0, 0, -0.03],
              [0, 0, 0.1],
              [0, 0, 0.21],
            ],
            [0.052, 0.048, 0.042],
            0.012,
            [0.45, 0.89, 0],
            '#992731',
          ),
        ],
        'SkierJackalopeLowerScarfGeo_1',
        true,
      ),
    },
    {
      id: 'SkierJackalopeLowerScarf_2',
      pivot: [0, 0, 0.195],
      geo: buildMergedColoredGeometry(
        [
          createSweptRibbonPart(
            [
              [0, 0, -0.03],
              [0, 0, 0.1],
              [0, 0, 0.21],
            ],
            [0.042, 0.036, 0.03],
            0.012,
            [0.45, 0.89, 0],
            '#992731',
          ),
        ],
        'SkierJackalopeLowerScarfGeo_2',
        true,
      ),
    },
    {
      id: 'SkierJackalopeLowerScarf_3',
      pivot: [0, 0, 0.195],
      geo: buildMergedColoredGeometry(
        [
          createSweptRibbonPart(
            [
              [0, 0, -0.03],
              [0, 0, 0.1],
              [0, 0, 0.2],
            ],
            [0.03, 0.024, 0.015],
            0.012,
            [0.45, 0.89, 0],
            '#992731',
          ),
        ],
        'SkierJackalopeLowerScarfGeo_3',
        true,
      ),
    },
  ];

  // Head: Tapered hare head + silver aviator goggles + swept-back ears + branching ivory antlers
  const headParts: ColoredGeometryPart[] = [
    createSpherePart(0.185, 10, 8, furBrown, { ty: 0.21, tz: -0.02, sx: 0.94, sy: 0.95, sz: 1.12 }),
    createTaperedBoxPart(0.15, 0.14, 0.085, 0.08, 0.18, furBrown, {
      ty: 0.165,
      tz: -0.22,
      rx: -Math.PI * 0.5,
    }),
    createSpherePart(0.085, 7, 5, cream, { tx: -0.1, ty: 0.14, tz: -0.15, sz: 1.1 }),
    createSpherePart(0.085, 7, 5, cream, { tx: 0.1, ty: 0.14, tz: -0.15, sz: 1.1 }),
    createSpherePart(0.03, 6, 4, '#b8766e', { ty: 0.168, tz: -0.315 }),
    // Silver-rimmed aviator goggles & brown leather strap (z <= 0.20)
    createTorusPart(0.188, 0.02, 6, 14, '#473324', { ty: 0.245, tz: -0.02, rx: Math.PI * 0.5 }),
    createTorusPart(0.058, 0.014, 6, 10, silverSki, { tx: -0.072, ty: 0.245, tz: -0.19, ry: 0.2 }),
    createTorusPart(0.058, 0.014, 6, 10, silverSki, { tx: 0.072, ty: 0.245, tz: -0.19, ry: -0.2 }),
    createCylinderPart(0.048, 0.048, 0.022, 8, lensTint, {
      tx: -0.072,
      ty: 0.245,
      tz: -0.192,
      rx: Math.PI * 0.5,
      ry: 0.2,
    }),
    createCylinderPart(0.048, 0.048, 0.022, 8, lensTint, {
      tx: 0.072,
      ty: 0.245,
      tz: -0.192,
      rx: Math.PI * 0.5,
      ry: -0.2,
    }),
  ];

  // Branching ivory antlers (long hare ears are articulated pivots under headGroup)
  for (const side of [-1, 1] as const) {
    headParts.push(
      // Branching ivory antler main beam
      createSweptTubePart(
        [
          [side * 0.07, 0.33, -0.06],
          [side * 0.14, 0.42, -0.04],
          [side * 0.21, 0.52, 0.02],
          [side * 0.23, 0.61, 0.06],
        ],
        [0.024, 0.02, 0.016, 0.01],
        6,
        ivory,
      ),
      // Forward brow tine
      createSweptTubePart(
        [
          [side * 0.115, 0.39, -0.05],
          [side * 0.155, 0.44, -0.14],
          [side * 0.165, 0.5, -0.18],
        ],
        [0.016, 0.012, 0.008],
        5,
        ivory,
      ),
      // Upper royal tine
      createSweptTubePart(
        [
          [side * 0.18, 0.48, -0.01],
          [side * 0.23, 0.55, -0.08],
          [side * 0.24, 0.6, -0.09],
        ],
        [0.015, 0.011, 0.007],
        5,
        ivory,
      ),
    );
  }

  const makeEar = (side: -1 | 1, id: string): SkierAnimatedSegmentDef => ({
    id,
    pivot: [side * 0.085, 0.3, 0.035],
    geo: buildMergedColoredGeometry(
      [
        createTaperedBoxPart(0.08, 0.055, 0.036, 0.028, 0.34, furBrown, {
          tx: side * 0.025,
          ty: 0.14,
          tz: 0.055,
          rx: 0.38,
          rz: -side * 0.22,
        }),
        createTaperedBoxPart(0.048, 0.02, 0.022, 0.016, 0.26, innerEar, {
          tx: side * 0.02,
          ty: 0.13,
          tz: 0.033,
          rx: 0.38,
          rz: -side * 0.22,
        }),
      ],
      `${id}Geo`,
      true,
    ),
  });
  const jackalopeLeftEar = makeEar(-1, 'SkierJackalopeEar_L');
  const jackalopeRightEar = makeEar(1, 'SkierJackalopeEar_R');

  // Pole-free tucked aerodynamic hare forelegs
  const makeArm = (side: 'L' | 'R') => {
    const sign = side === 'L' ? -1 : 1;
    const parts: ColoredGeometryPart[] = [
      createSpherePart(0.082, 8, 6, furBrown, { tx: -sign * 0.075, ty: -0.01 }),
      createCylinderPart(0.068, 0.056, 0.24, 8, furBrown, {
        tx: sign * 0.01,
        ty: -0.13,
        tz: -0.03,
        rz: sign * 0.16,
        rx: 0.22,
      }),
      createCylinderPart(0.054, 0.046, 0.18, 8, furDark, {
        tx: sign * 0.07,
        ty: -0.29,
        tz: -0.08,
        rz: sign * 0.14,
        rx: 0.45,
      }),
      createSpherePart(0.064, 8, 6, cream, {
        tx: sign * 0.095,
        ty: -0.365,
        tz: -0.125,
        sx: 0.9,
        sz: 1.25,
      }),
    ];
    return buildMergedColoredGeometry(parts, `SkierJackalopeArmGeo_${side}`, true);
  };

  return {
    leftSkiGeo: makeSki('L'),
    rightSkiGeo: makeSki('R'),
    leftLegGeo: makeLeg('L'),
    rightLegGeo: makeLeg('R'),
    upperBodyGeo: buildMergedColoredGeometry(upperParts, 'SkierJackalopeUpperBodyGeo', true),
    headGeo: buildMergedColoredGeometry(headParts, 'SkierJackalopeHeadGeo', true),
    leftArmGeo: makeArm('L'),
    rightArmGeo: makeArm('R'),
    animated: {
      jackalopeUpperScarf,
      jackalopeLowerScarf,
      jackalopeLeftEar,
      jackalopeRightEar,
    },
  };
}

// ============================================================================
// 4. GNOME (Skier Gnome: Tall Nordic cone hat, lush white beard, rosy button nose, slate-blue coat)
// ============================================================================
function buildGnomeCharacter(palette: readonly string[]): SkierCharacterGeometries {
  const coatBlue = palette[0] ?? DEFAULT_PALETTES.gnome[0];
  const brownPants = palette[1] ?? DEFAULT_PALETTES.gnome[1];
  const scarlet = palette[2] ?? DEFAULT_PALETTES.gnome[2];
  const honeyWood = palette[3] ?? DEFAULT_PALETTES.gnome[3];
  const beardWhite = '#f5f2ea';
  const creamTrim = '#f2e8d4';
  const skin = '#efc0a4';
  const pinkNose = '#e58e7c';
  const darkBoots = '#35251b';
  const brass = '#c99c52';
  const darkShaft = '#2d3540';

  const makeSki = (side: 'L' | 'R') =>
    buildSkiGeometry(
      {
        baseColor: honeyWood,
        tipColor: honeyWood,
        stripeColor: '#916c3e',
        bindingColor: brownPants,
        trimColor: '#755432',
        width: 0.145,
        stripePattern: 'woodGrain',
      },
      side,
      `SkierGnomeSkiGeo_${side}`,
    );

  const makeLeg = (side: 'L' | 'R') => {
    const sign = side === 'L' ? -1 : 1;
    const parts: ColoredGeometryPart[] = [];
    appendStandardBootAndLeg(parts, sign, brownPants, '#4d382b', darkBoots, brownPants, 0.2);
    return buildMergedColoredGeometry(parts, `SkierGnomeLegGeo_${side}`, true);
  };

  // Upper body: Cozy plump slate-blue winter coat with leather belt & wooden buttons
  const upperParts: ColoredGeometryPart[] = [
    createTaperedBoxPart(0.6, 0.37, 0.54, 0.35, 0.64, coatBlue, { ty: 0.34 }),
    createBoxPart(0.61, 0.075, 0.38, '#2d536c', { ty: 0.065 }),
    // Leather belt + brass buckle
    createBoxPart(0.605, 0.075, 0.382, brownPants, { ty: 0.22 }),
    createBoxPart(0.11, 0.095, 0.032, brass, { ty: 0.22, tz: -0.194 }),
    createBoxPart(0.055, 0.05, 0.036, brownPants, { ty: 0.22, tz: -0.198 }),
    // Front buttons (lower button visible beneath lush beard)
    createCylinderPart(0.028, 0.028, 0.02, 8, brownPants, { ty: 0.12, tz: -0.192, rx: Math.PI * 0.5 }),
    createCylinderPart(0.028, 0.028, 0.02, 8, brownPants, { ty: 0.32, tz: -0.185, rx: Math.PI * 0.5 }),
  ];

  // Head: Rosy face + big pink button nose + curled mustache + thick white beard + tall Nordic scarlet hat
  const headParts: ColoredGeometryPart[] = [
    createSpherePart(0.2, 10, 8, skin, { ty: 0.185, sx: 1.04, sy: 0.92 }),
    // Big round bulbous pink nose & rosy cheeks
    createSpherePart(0.074, 9, 7, pinkNose, { ty: 0.17, tz: -0.215, sx: 1.08, sy: 0.94 }),
    createSpherePart(0.048, 7, 5, '#e69b8a', { tx: -0.115, ty: 0.155, tz: -0.165 }),
    createSpherePart(0.048, 7, 5, '#e69b8a', { tx: 0.115, ty: 0.155, tz: -0.165 }),
    // Tiny dark eyes peeking under hat rim
    createSpherePart(0.018, 6, 4, '#1e242b', { tx: -0.075, ty: 0.225, tz: -0.185 }),
    createSpherePart(0.018, 6, 4, '#1e242b', { tx: 0.075, ty: 0.225, tz: -0.185 }),
    // Fluffy white side locks
    createSpherePart(0.075, 7, 5, beardWhite, { tx: -0.185, ty: 0.17, tz: -0.04 }),
    createSpherePart(0.075, 7, 5, beardWhite, { tx: 0.185, ty: 0.17, tz: -0.04 }),
    // Curled white mustache
    createSweptTubePart(
      [
        [0, 0.125, -0.225],
        [-0.06, 0.12, -0.23],
        [-0.12, 0.105, -0.21],
        [-0.155, 0.125, -0.185],
      ],
      [0.036, 0.042, 0.032, 0.014],
      7,
      beardWhite,
    ),
    createSweptTubePart(
      [
        [0, 0.125, -0.225],
        [0.06, 0.12, -0.23],
        [0.12, 0.105, -0.21],
        [0.155, 0.125, -0.185],
      ],
      [0.036, 0.042, 0.032, 0.014],
      7,
      beardWhite,
    ),
    // Thick layered snow-white beard tapering smoothly down across upper chest (tilted slightly forward)
    createTaperedBoxPart(0.11, 0.085, 0.34, 0.135, 0.32, beardWhite, {
      ty: -0.03,
      tz: -0.205,
      rx: -0.1,
    }),
    createSpherePart(0.135, 8, 6, beardWhite, { ty: 0.03, tz: -0.195, sx: 1.15, sy: 1.0, sz: 0.72 }),
    createSpherePart(0.058, 7, 5, beardWhite, { ty: -0.19, tz: -0.22 }),
    // Tall pointed scarlet Nordic knit hat brim & lower cream band (upper cone is articulated)
    createCylinderPart(0.215, 0.228, 0.08, 12, scarlet, { ty: 0.285, tz: -0.015 }),
    createCylinderPart(0.2, 0.215, 0.042, 12, creamTrim, { ty: 0.34, tz: -0.012 }),
  ];

  // Articulated 3-segment floppy scarlet Nordic hat cone with generous rounded hinge caps
  const gnomeHat: SkierAnimatedSegmentDef[] = [
    {
      id: 'SkierGnomeHat_0',
      pivot: [0, 0.355, -0.01],
      geo: buildMergedColoredGeometry(
        [
          createSpherePart(0.185, 10, 6, scarlet, { ty: -0.01, sy: 0.42 }),
          createCylinderPart(0.145, 0.198, 0.125, 12, scarlet, { ty: 0.055, tz: 0.004 }),
          createCylinderPart(0.122, 0.146, 0.048, 12, creamTrim, { ty: 0.135, tz: 0.01 }),
        ],
        'SkierGnomeHatGeo_0',
        true,
      ),
    },
    {
      id: 'SkierGnomeHat_1',
      pivot: [0, 0.155, 0.012],
      geo: buildMergedColoredGeometry(
        [
          createSpherePart(0.12, 10, 6, scarlet, { ty: -0.006, sy: 0.58 }),
          createCylinderPart(0.072, 0.12, 0.155, 12, scarlet, { ty: 0.072, tz: 0.006 }),
        ],
        'SkierGnomeHatGeo_1',
        true,
      ),
    },
    {
      id: 'SkierGnomeHat_2',
      pivot: [0, 0.145, 0.01],
      geo: buildMergedColoredGeometry(
        [
          createSpherePart(0.072, 8, 6, scarlet, { ty: -0.005, sy: 0.65 }),
          createConePart(0.074, 0.185, 10, scarlet, { ty: 0.088, tz: 0.012, rx: 0.18 }),
        ],
        'SkierGnomeHatGeo_2',
        true,
      ),
    },
  ];

  const makeArm = (side: 'L' | 'R') => {
    const sign = side === 'L' ? -1 : 1;
    const parts: ColoredGeometryPart[] = [
      createSpherePart(0.092, 8, 6, coatBlue, { tx: -sign * 0.03, ty: -0.01 }),
      createCylinderPart(0.085, 0.075, 0.34, 8, coatBlue, {
        tx: sign * 0.045,
        ty: -0.17,
        tz: -0.02,
        rz: sign * 0.26,
        rx: 0.12,
      }),
      createCylinderPart(0.084, 0.08, 0.055, 8, '#2d536c', {
        tx: sign * 0.095,
        ty: -0.31,
        tz: -0.04,
        rz: sign * 0.26,
        rx: 0.12,
      }),
      createSpherePart(0.078, 8, 6, scarlet, {
        tx: sign * 0.12,
        ty: -0.38,
        tz: -0.05,
        sy: 1.15,
      }),
    ];
    appendClassicSkiPole(parts, sign, darkShaft, brownPants, honeyWood);
    return buildMergedColoredGeometry(parts, `SkierGnomeArmGeo_${side}`, true);
  };

  return {
    leftSkiGeo: makeSki('L'),
    rightSkiGeo: makeSki('R'),
    leftLegGeo: makeLeg('L'),
    rightLegGeo: makeLeg('R'),
    upperBodyGeo: buildMergedColoredGeometry(upperParts, 'SkierGnomeUpperBodyGeo', true),
    headGeo: buildMergedColoredGeometry(headParts, 'SkierGnomeHeadGeo', true),
    leftArmGeo: makeArm('L'),
    rightArmGeo: makeArm('R'),
    animated: {
      gnomeHat,
    },
  };
}

// ============================================================================
// 5. NUTCRACKER (Skier Nutcracker: Shako hat, teal soldier tunic, gold epaulets, crimson pants)
// ============================================================================
function buildNutcrackerCharacter(palette: readonly string[]): SkierCharacterGeometries {
  const tealTunic = palette[0] ?? DEFAULT_PALETTES.nutcracker[0];
  const crimsonPants = palette[1] ?? DEFAULT_PALETTES.nutcracker[1];
  const goldTrim = palette[2] ?? DEFAULT_PALETTES.nutcracker[2];
  const folkRedSki = palette[3] ?? DEFAULT_PALETTES.nutcracker[3];
  const matteBlack = '#1d242a';
  const peachWood = '#f2c9a6';
  const rosyCheek = '#dc5b5b';
  const crispWhite = '#f6f2e8';
  const curlHair = '#dcd6cc';
  const darkShaft = '#2a313a';

  const makeSki = (side: 'L' | 'R') =>
    buildSkiGeometry(
      {
        baseColor: folkRedSki,
        tipColor: folkRedSki,
        stripeColor: tealTunic,
        bindingColor: matteBlack,
        trimColor: goldTrim,
        stripePattern: 'folkDiamond',
      },
      side,
      `SkierNutcrackerSkiGeo_${side}`,
    );

  const makeLeg = (side: 'L' | 'R') => {
    const sign = side === 'L' ? -1 : 1;
    const parts: ColoredGeometryPart[] = [
      // Bright crimson trousers with vertical gold side stripe
      createTaperedBoxPart(0.17, 0.2, 0.18, 0.21, 0.22, crimsonPants, {
        tx: sign * 0.025,
        ty: -0.11,
      }),
      createBoxPart(0.025, 0.21, 0.055, goldTrim, {
        tx: sign * 0.105,
        ty: -0.11,
      }),
      // Tall glossy black jackboots with gold top cuffs
      createBoxPart(0.18, 0.048, 0.215, goldTrim, {
        tx: sign * 0.042,
        ty: -0.22,
      }),
      createTaperedBoxPart(0.165, 0.26, 0.16, 0.21, 0.2, matteBlack, {
        tx: sign * 0.048,
        ty: -0.33,
        tz: -0.02,
      }),
      createBoxPart(0.155, 0.05, 0.08, matteBlack, {
        tx: sign * 0.048,
        ty: -0.405,
        tz: -0.14,
      }),
    ];
    return buildMergedColoredGeometry(parts, `SkierNutcrackerLegGeo_${side}`, true);
  };

  // Upper body: Tailored deep-teal toy-soldier tunic + gold epaulets + crossed white baldrics
  const upperParts: ColoredGeometryPart[] = [
    createTaperedBoxPart(0.46, 0.32, 0.5, 0.32, 0.58, tealTunic, { ty: 0.37 }),
    // Crimson/teal flared coat tails at hip
    createTaperedBoxPart(0.56, 0.35, 0.48, 0.32, 0.14, tealTunic, { ty: 0.07 }),
    createBoxPart(0.565, 0.032, 0.355, goldTrim, { ty: 0.02 }),
    // Crimson high collar
    createCylinderPart(0.185, 0.195, 0.09, 10, crimsonPants, { ty: 0.68 }),
    // Prominent golden-brass shoulder epaulets
    createBoxPart(0.13, 0.065, 0.26, goldTrim, { tx: -0.265, ty: 0.655, rz: 0.18 }),
    createBoxPart(0.13, 0.065, 0.26, goldTrim, { tx: 0.265, ty: 0.655, rz: -0.18 }),
    createBoxPart(0.09, 0.035, 0.2, crimsonPants, { tx: -0.26, ty: 0.68, rz: 0.18 }),
    createBoxPart(0.09, 0.035, 0.2, crimsonPants, { tx: 0.26, ty: 0.68, rz: -0.18 }),
    // Crossed crisp white baldrics + gold piping (stays within z <= 0.175)
    createBoxPart(0.065, 0.62, 0.34, crispWhite, { ty: 0.42, rz: 0.68 }),
    createBoxPart(0.065, 0.62, 0.34, crispWhite, { ty: 0.42, rz: -0.68 }),
    // Black waist belt + gold buckle + chest brass buttons
    createBoxPart(0.495, 0.07, 0.342, matteBlack, { ty: 0.175 }),
    createBoxPart(0.105, 0.088, 0.028, goldTrim, { ty: 0.175, tz: -0.178 }),
    createCylinderPart(0.025, 0.025, 0.022, 8, goldTrim, { tx: -0.07, ty: 0.52, tz: -0.172, rx: Math.PI * 0.5 }),
    createCylinderPart(0.025, 0.025, 0.022, 8, goldTrim, { tx: 0.07, ty: 0.52, tz: -0.172, rx: Math.PI * 0.5 }),
    createCylinderPart(0.025, 0.025, 0.022, 8, goldTrim, { tx: -0.07, ty: 0.31, tz: -0.172, rx: Math.PI * 0.5 }),
    createCylinderPart(0.025, 0.025, 0.022, 8, goldTrim, { tx: 0.07, ty: 0.31, tz: -0.172, rx: Math.PI * 0.5 }),
  ];

  // Head: Carved wooden face, rosy cheeks, curled black mustache, teeth, chin-beard, shako hat
  const headParts: ColoredGeometryPart[] = [
    createTaperedBoxPart(0.32, 0.29, 0.34, 0.31, 0.3, peachWood, { ty: 0.19 }),
    // Rosy cheeks, wooden nose, dark eyes & expressive brows
    createSpherePart(0.048, 7, 5, rosyCheek, { tx: -0.105, ty: 0.175, tz: -0.15 }),
    createSpherePart(0.048, 7, 5, rosyCheek, { tx: 0.105, ty: 0.175, tz: -0.15 }),
    createTaperedBoxPart(0.055, 0.06, 0.036, 0.04, 0.08, '#e3ad87', { ty: 0.195, tz: -0.175 }),
    createSpherePart(0.022, 6, 4, matteBlack, { tx: -0.068, ty: 0.24, tz: -0.155 }),
    createSpherePart(0.022, 6, 4, matteBlack, { tx: 0.068, ty: 0.24, tz: -0.155 }),
    createBoxPart(0.068, 0.02, 0.022, matteBlack, { tx: -0.07, ty: 0.275, tz: -0.158, rz: 0.1 }),
    createBoxPart(0.068, 0.02, 0.022, matteBlack, { tx: 0.07, ty: 0.275, tz: -0.158, rz: -0.1 }),
    // Big curled black handlebar mustache
    createSweptTubePart(
      [
        [0, 0.145, -0.175],
        [-0.065, 0.145, -0.18],
        [-0.13, 0.135, -0.165],
        [-0.17, 0.165, -0.145],
      ],
      [0.028, 0.032, 0.024, 0.011],
      7,
      matteBlack,
    ),
    createSweptTubePart(
      [
        [0, 0.145, -0.175],
        [0.065, 0.145, -0.18],
        [0.13, 0.135, -0.165],
        [0.17, 0.165, -0.145],
      ],
      [0.028, 0.032, 0.024, 0.011],
      7,
      matteBlack,
    ),
    // Grinning wooden teeth strip & carved white chin-beard block
    createBoxPart(0.15, 0.055, 0.045, crispWhite, { ty: 0.09, tz: -0.16 }),
    createBoxPart(0.014, 0.056, 0.05, '#3b2c26', { tx: -0.035, ty: 0.09, tz: -0.162 }),
    createBoxPart(0.014, 0.056, 0.05, '#3b2c26', { tx: 0.035, ty: 0.09, tz: -0.162 }),
    createTaperedBoxPart(0.085, 0.055, 0.125, 0.065, 0.12, '#ede8dc', {
      ty: 0.0,
      tz: -0.165,
    }),
    // Fluffy white-grey wavy side hair curls
    createCylinderPart(0.055, 0.062, 0.22, 8, curlHair, { tx: -0.185, ty: 0.17, tz: -0.01 }),
    createCylinderPart(0.055, 0.062, 0.22, 8, curlHair, { tx: 0.185, ty: 0.17, tz: -0.01 }),
    createSpherePart(0.058, 7, 5, curlHair, { tx: -0.19, ty: 0.065, tz: -0.01 }),
    createSpherePart(0.058, 7, 5, curlHair, { tx: 0.19, ty: 0.065, tz: -0.01 }),
    // Tall matte-black cylindrical shako hat with gold band, visor & sunburst badge (z <= 0.215)
    createCylinderPart(0.215, 0.195, 0.34, 12, matteBlack, { ty: 0.49 }),
    createCylinderPart(0.205, 0.2, 0.048, 12, goldTrim, { ty: 0.355 }),
    createBoxPart(0.28, 0.028, 0.13, matteBlack, { ty: 0.33, tz: -0.18, rx: 0.2 }),
    createCylinderPart(0.058, 0.058, 0.025, 8, goldTrim, {
      ty: 0.49,
      tz: -0.205,
      rx: Math.PI * 0.5,
    }),
    createSpherePart(0.032, 6, 4, crimsonPants, { ty: 0.49, tz: -0.218 }),
  ];

  const makeArm = (side: 'L' | 'R') => {
    const sign = side === 'L' ? -1 : 1;
    const parts: ColoredGeometryPart[] = [
      createSpherePart(0.082, 8, 6, tealTunic, { tx: -sign * 0.035, ty: -0.01 }),
      createCylinderPart(0.072, 0.065, 0.34, 8, tealTunic, {
        tx: sign * 0.045,
        ty: -0.17,
        tz: -0.02,
        rz: sign * 0.26,
        rx: 0.12,
      }),
      createCylinderPart(0.078, 0.074, 0.045, 8, crimsonPants, {
        tx: sign * 0.09,
        ty: -0.295,
        tz: -0.035,
        rz: sign * 0.26,
        rx: 0.12,
      }),
      createCylinderPart(0.08, 0.076, 0.025, 8, goldTrim, {
        tx: sign * 0.098,
        ty: -0.325,
        tz: -0.042,
        rz: sign * 0.26,
        rx: 0.12,
      }),
      createSpherePart(0.07, 8, 6, peachWood, {
        tx: sign * 0.12,
        ty: -0.38,
        tz: -0.05,
        sy: 1.12,
      }),
    ];
    appendClassicSkiPole(parts, sign, darkShaft, goldTrim, goldTrim);
    return buildMergedColoredGeometry(parts, `SkierNutcrackerArmGeo_${side}`, true);
  };

  return {
    leftSkiGeo: makeSki('L'),
    rightSkiGeo: makeSki('R'),
    leftLegGeo: makeLeg('L'),
    rightLegGeo: makeLeg('R'),
    upperBodyGeo: buildMergedColoredGeometry(upperParts, 'SkierNutcrackerUpperBodyGeo', true),
    headGeo: buildMergedColoredGeometry(headParts, 'SkierNutcrackerHeadGeo', true),
    leftArmGeo: makeArm('L'),
    rightArmGeo: makeArm('R'),
  };
}

// ============================================================================
// 6. CLOCKWORK MAN (Skier Clockwork: Brass armor, glowing clock face, boiler pack, tattered cape, chronometer staff)
// ============================================================================
function buildClockworkCharacter(palette: readonly string[]): SkierCharacterGeometries {
  const brass = palette[0] ?? DEFAULT_PALETTES.clockwork[0];
  const bronze = palette[1] ?? DEFAULT_PALETTES.clockwork[1];
  const ivoryDial = palette[2] ?? DEFAULT_PALETTES.clockwork[2];
  const skiWood = palette[3] ?? DEFAULT_PALETTES.clockwork[3];
  const copper = '#a86436';
  const darkSteel = '#242930';
  const silverStaff = '#cfd8e3';
  const strapBrown = '#593b1d';

  const makeSki = (side: 'L' | 'R') =>
    buildSkiGeometry(
      {
        baseColor: skiWood,
        tipColor: brass,
        stripeColor: bronze,
        bindingColor: bronze,
        trimColor: brass,
        stripePattern: 'brassCap',
      },
      side,
      `SkierClockworkSkiGeo_${side}`,
    );

  const makeLeg = (side: 'L' | 'R') => {
    const sign = side === 'L' ? -1 : 1;
    const parts: ColoredGeometryPart[] = [
      // Articulated brass & bronze ball-jointed legs
      createSpherePart(0.072, 8, 6, bronze, { tx: sign * 0.015, ty: -0.025 }),
      createCylinderPart(0.068, 0.06, 0.17, 8, brass, { tx: sign * 0.028, ty: -0.115 }),
      createSpherePart(0.072, 8, 6, bronze, { tx: sign * 0.036, ty: -0.205 }),
      createCylinderPart(0.062, 0.056, 0.15, 8, brass, { tx: sign * 0.044, ty: -0.29 }),
      createTaperedBoxPart(0.16, 0.25, 0.14, 0.18, 0.11, bronze, {
        tx: sign * 0.048,
        ty: -0.375,
        tz: -0.02,
      }),
      createBoxPart(0.15, 0.055, 0.09, brass, {
        tx: sign * 0.048,
        ty: -0.402,
        tz: -0.145,
      }),
    ];
    return buildMergedColoredGeometry(parts, `SkierClockworkLegGeo_${side}`, true);
  };

  // Upper body: Riveted brass chestplate + gear emblem + compact boiler pack + billowing cape to -X
  const upperParts: ColoredGeometryPart[] = [
    // Pelvis plate & bronze mechanical waist joint
    createTaperedBoxPart(0.42, 0.28, 0.36, 0.25, 0.14, brass, { ty: 0.08 }),
    createCylinderPart(0.12, 0.11, 0.16, 10, bronze, { ty: 0.2 }),
    // Segmented riveted brass cuirass chestplate
    createTaperedBoxPart(0.38, 0.28, 0.52, 0.34, 0.42, brass, { ty: 0.47 }),
    createBoxPart(0.535, 0.05, 0.35, bronze, { ty: 0.65 }),
    // Crossed leather straps & chest clockwork gear medallion
    createBoxPart(0.052, 0.46, 0.355, strapBrown, { ty: 0.46, rz: 0.65 }),
    createBoxPart(0.052, 0.46, 0.355, strapBrown, { ty: 0.46, rz: -0.65 }),
    createCylinderPart(0.105, 0.105, 0.032, 10, bronze, { ty: 0.47, tz: -0.175, rx: Math.PI * 0.5 }),
    createCylinderPart(0.072, 0.072, 0.038, 8, brass, { ty: 0.47, tz: -0.18, rx: Math.PI * 0.5 }),
    createCylinderPart(0.028, 0.028, 0.044, 6, darkSteel, { ty: 0.47, tz: -0.184, rx: Math.PI * 0.5 }),
    // Compact copper boiler pack strictly z <= 0.22 with twin brass exhaust chimneys
    createCylinderPart(0.11, 0.12, 0.28, 10, copper, { ty: 0.47, tz: 0.16, sz: 0.5 }),
    createBoxPart(0.24, 0.04, 0.11, brass, { ty: 0.56, tz: 0.165 }),
    createBoxPart(0.24, 0.04, 0.11, brass, { ty: 0.38, tz: 0.165 }),
    createCylinderPart(0.028, 0.03, 0.16, 8, brass, { tx: -0.09, ty: 0.66, tz: 0.16 }),
    createCylinderPart(0.028, 0.03, 0.16, 8, brass, { tx: 0.09, ty: 0.66, tz: 0.16 }),
    createCylinderPart(0.038, 0.028, 0.035, 8, bronze, { tx: -0.09, ty: 0.74, tz: 0.16 }),
    createCylinderPart(0.038, 0.028, 0.035, 8, bronze, { tx: 0.09, ty: 0.74, tz: 0.16 }),
    // Tattered bronze-brown billowing cape sweeping sharply to -X (clear of x in [-0.35, 0.35] backpack zone!)
    createBoxPart(0.14, 0.075, 0.1, bronze, { tx: -0.22, ty: 0.65, tz: 0.15 }),
    createBillowingCapePart(
      [
        { x: -0.22, yTop: 0.66, yBot: 0.36, z: 0.17, halfThick: 0.016 },
        { x: -0.37, yTop: 0.62, yBot: 0.26, z: 0.19, halfThick: 0.016 },
        { x: -0.54, yTop: 0.56, yBot: 0.22, z: 0.24, halfThick: 0.016 },
        { x: -0.71, yTop: 0.51, yBot: 0.29, z: 0.26, halfThick: 0.015 },
        { x: -0.84, yTop: 0.45, yBot: 0.25, z: 0.23, halfThick: 0.014 },
      ],
      bronze,
    ),
    // Tattered bottom cape tabs & decorative brass cog medallions on cape face
    createTaperedBoxPart(0.02, 0.03, 0.12, 0.03, 0.12, bronze, {
      tx: -0.45,
      ty: 0.19,
      tz: 0.21,
      rz: 0.22,
    }),
    createTaperedBoxPart(0.02, 0.03, 0.12, 0.03, 0.13, bronze, {
      tx: -0.62,
      ty: 0.2,
      tz: 0.25,
      rz: 0.32,
    }),
    createCylinderPart(0.055, 0.055, 0.038, 8, brass, {
      tx: -0.56,
      ty: 0.41,
      tz: 0.24,
      rx: Math.PI * 0.5,
      ry: -0.18,
    }),
    createCylinderPart(0.038, 0.038, 0.038, 8, brass, {
      tx: -0.7,
      ty: 0.37,
      tz: 0.25,
      rx: Math.PI * 0.5,
      ry: 0.15,
    }),
  ];

  // Head: Cylindrical brass head, aviator domed cap + visor, front clock bezel & dark hands
  const headParts: ColoredGeometryPart[] = [
    createCylinderPart(0.185, 0.185, 0.24, 12, brass, { ty: 0.2 }),
    createCylinderPart(0.13, 0.15, 0.075, 10, bronze, { ty: 0.06 }),
    // Riveted brass aviator dome helmet & peaked front cap brim (z <= 0.21)
    createSpherePart(0.205, 12, 8, bronze, { ty: 0.31, sy: 0.88 }),
    createBoxPart(0.045, 0.14, 0.34, brass, { ty: 0.38, tz: 0.0 }),
    createBoxPart(0.26, 0.032, 0.14, brass, { ty: 0.31, tz: -0.2, rx: 0.2 }),
    // Front clock face brass bezel & recessed backing
    createTorusPart(0.132, 0.024, 7, 14, bronze, { ty: 0.2, tz: -0.188 }),
    createCylinderPart(0.122, 0.122, 0.022, 12, darkSteel, {
      ty: 0.2,
      tz: -0.182,
      rx: Math.PI * 0.5,
    }),
    // Crisp dark clock hands standing cleanly proud of the illuminated ivory dial (z = -0.214)
    createBoxPart(0.018, 0.085, 0.014, darkSteel, { tx: -0.024, ty: 0.228, tz: -0.214, rz: 0.55 }),
    createBoxPart(0.015, 0.105, 0.014, darkSteel, { tx: 0.034, ty: 0.232, tz: -0.214, rz: -0.72 }),
    createSpherePart(0.018, 6, 4, bronze, { ty: 0.2, tz: -0.216 }),
  ];

  // Illuminated ivory clock face dial (unlit beaconGlowMaterial)
  const headGlowParts: ColoredGeometryPart[] = [
    createCylinderPart(0.118, 0.118, 0.016, 12, ivoryDial, {
      ty: 0.2,
      tz: -0.2,
      rx: Math.PI * 0.5,
    }),
  ];

  // Left arm: articulated ball-jointed brass arm, poised dynamically (no pole)
  const leftArmParts: ColoredGeometryPart[] = [
    createSpherePart(0.082, 8, 6, bronze, { tx: 0.035, ty: -0.01 }),
    createCylinderPart(0.064, 0.056, 0.17, 8, brass, {
      tx: -0.025,
      ty: -0.1,
      tz: -0.01,
      rz: -0.24,
      rx: 0.12,
    }),
    createSpherePart(0.066, 8, 6, bronze, { tx: -0.06, ty: -0.195, tz: -0.025 }),
    createCylinderPart(0.056, 0.048, 0.16, 8, brass, {
      tx: -0.095,
      ty: -0.285,
      tz: -0.04,
      rz: -0.22,
      rx: 0.14,
    }),
    createSpherePart(0.064, 8, 6, bronze, { tx: -0.12, ty: -0.38, tz: -0.05, sy: 1.15 }),
  ];

  // Right arm: articulated brass arm holding silver-steel chronometer staff topped with round pocket-watch
  const rightArmParts: ColoredGeometryPart[] = [
    createSpherePart(0.082, 8, 6, bronze, { tx: -0.035, ty: -0.01 }),
    createCylinderPart(0.064, 0.056, 0.17, 8, brass, {
      tx: 0.025,
      ty: -0.1,
      tz: -0.01,
      rz: 0.24,
      rx: 0.12,
    }),
    createSpherePart(0.066, 8, 6, bronze, { tx: 0.06, ty: -0.195, tz: -0.025 }),
    createCylinderPart(0.056, 0.048, 0.16, 8, brass, {
      tx: 0.095,
      ty: -0.285,
      tz: -0.04,
      rz: 0.22,
      rx: 0.14,
    }),
    createSpherePart(0.064, 8, 6, bronze, { tx: 0.12, ty: -0.38, tz: -0.05, sy: 1.15 }),
    // Long metallic chronometer staff passing cleanly through gauntlet (0.12, -0.38, -0.05)
    createCylinderPart(0.02, 0.017, 1.04, 8, silverStaff, {
      tx: 0.12,
      ty: -0.37,
      tz: -0.052,
      rx: -0.14,
    }),
    createCylinderPart(0.03, 0.026, 0.04, 8, bronze, {
      tx: 0.12,
      ty: 0.125,
      tz: -0.124,
      rx: -0.14,
    }),
    // Pocket-watch case, bezel, crown knob & clock hands (front -Z & rear +Z so visible from chase cam too!)
    createCylinderPart(0.118, 0.118, 0.056, 12, brass, {
      tx: 0.12,
      ty: 0.24,
      tz: -0.138,
      rx: Math.PI * 0.5,
    }),
    createTorusPart(0.112, 0.018, 6, 14, bronze, { tx: 0.12, ty: 0.24, tz: -0.168 }),
    createTorusPart(0.112, 0.018, 6, 14, bronze, { tx: 0.12, ty: 0.24, tz: -0.108 }),
    createCylinderPart(0.022, 0.022, 0.04, 8, bronze, { tx: 0.12, ty: 0.375, tz: -0.138 }),
    // Front & rear watch hands
    createBoxPart(0.014, 0.065, 0.012, darkSteel, { tx: 0.102, ty: 0.26, tz: -0.184, rz: 0.55 }),
    createBoxPart(0.012, 0.082, 0.012, darkSteel, { tx: 0.146, ty: 0.262, tz: -0.184, rz: -0.7 }),
    createBoxPart(0.014, 0.065, 0.012, darkSteel, { tx: 0.138, ty: 0.26, tz: -0.092, rz: -0.55 }),
    createBoxPart(0.012, 0.082, 0.012, darkSteel, { tx: 0.094, ty: 0.262, tz: -0.092, rz: 0.7 }),
  ];

  // Illuminated pocket-watch dial faces (front & back)
  const rightArmGlowParts: ColoredGeometryPart[] = [
    createCylinderPart(0.1, 0.1, 0.068, 12, ivoryDial, {
      tx: 0.12,
      ty: 0.24,
      tz: -0.138,
      rx: Math.PI * 0.5,
    }),
  ];

  return {
    leftSkiGeo: makeSki('L'),
    rightSkiGeo: makeSki('R'),
    leftLegGeo: makeLeg('L'),
    rightLegGeo: makeLeg('R'),
    upperBodyGeo: buildMergedColoredGeometry(upperParts, 'SkierClockworkUpperBodyGeo', true),
    headGeo: buildMergedColoredGeometry(headParts, 'SkierClockworkHeadGeo', true),
    headGlowGeo: buildMergedColoredGeometry(headGlowParts, 'SkierClockworkHeadGlowGeo', true),
    leftArmGeo: buildMergedColoredGeometry(leftArmParts, 'SkierClockworkLeftArmGeo', true),
    rightArmGeo: buildMergedColoredGeometry(rightArmParts, 'SkierClockworkRightArmGeo', true),
    rightArmGlowGeo: buildMergedColoredGeometry(
      rightArmGlowParts,
      'SkierClockworkRightArmGlowGeo',
      true,
    ),
  };
}

interface SkierGeometryBlueprint {
  readonly name: string;
  readonly position: Float32Array;
  readonly normal: Float32Array;
  readonly color: Float32Array;
  readonly smoothNormal: Float32Array | null;
  readonly boundingBox: THREE.Box3 | null;
  readonly boundingSphere: THREE.Sphere | null;
}

interface SkierAnimatedSegmentBlueprint {
  readonly id: string;
  readonly pivot: readonly [number, number, number];
  readonly geo: SkierGeometryBlueprint;
  readonly glowGeo?: SkierGeometryBlueprint;
  readonly glowName?: string;
}

interface SkierAnimatedPartsBlueprint {
  readonly foxTail?: readonly SkierAnimatedSegmentBlueprint[];
  readonly foxScarf?: readonly SkierAnimatedSegmentBlueprint[];
  readonly jackalopeUpperScarf?: readonly SkierAnimatedSegmentBlueprint[];
  readonly jackalopeLowerScarf?: readonly SkierAnimatedSegmentBlueprint[];
  readonly jackalopeLeftEar?: SkierAnimatedSegmentBlueprint;
  readonly jackalopeRightEar?: SkierAnimatedSegmentBlueprint;
  readonly badgerLantern?: SkierAnimatedSegmentBlueprint;
  readonly gnomeHat?: readonly SkierAnimatedSegmentBlueprint[];
}

interface SkierCharacterBlueprint {
  readonly leftSkiGeo: SkierGeometryBlueprint;
  readonly rightSkiGeo: SkierGeometryBlueprint;
  readonly leftLegGeo: SkierGeometryBlueprint;
  readonly rightLegGeo: SkierGeometryBlueprint;
  readonly upperBodyGeo: SkierGeometryBlueprint;
  readonly headGeo: SkierGeometryBlueprint;
  readonly leftArmGeo: SkierGeometryBlueprint;
  readonly rightArmGeo: SkierGeometryBlueprint;
  readonly headGlowGeo?: SkierGeometryBlueprint;
  readonly rightArmGlowGeo?: SkierGeometryBlueprint;
  readonly animated?: SkierAnimatedPartsBlueprint;
}

const MAX_BLUEPRINT_CACHE_ENTRIES = 24;
const SKIER_BLUEPRINT_CACHE = new Map<string, SkierCharacterBlueprint>();
const SKIER_GPU_GEOMETRY_CACHE = new WeakMap<
  GraphicsUtils,
  Map<string, SkierCharacterGeometries>
>();

function captureGeometryBlueprint(geo: THREE.BufferGeometry): SkierGeometryBlueprint {
  if (!geo.boundingBox) geo.computeBoundingBox();
  if (!geo.boundingSphere) geo.computeBoundingSphere();
  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
  const normAttr = geo.getAttribute('normal') as THREE.BufferAttribute;
  const colorAttr = geo.getAttribute('color') as THREE.BufferAttribute;
  const smoothAttr = geo.getAttribute('aSmoothNormal') as THREE.BufferAttribute | undefined;
  return {
    name: geo.name,
    position: posAttr.array as Float32Array,
    normal: normAttr.array as Float32Array,
    color: colorAttr.array as Float32Array,
    smoothNormal: smoothAttr ? (smoothAttr.array as Float32Array) : null,
    boundingBox: geo.boundingBox ? geo.boundingBox.clone() : null,
    boundingSphere: geo.boundingSphere ? geo.boundingSphere.clone() : null,
  };
}

function instantiateGeometryBlueprint(bp: SkierGeometryBlueprint): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.name = bp.name;
  // Fresh BufferAttribute wrappers over shared immutable Float32Arrays keep disposal isolated per BufferGeometry.
  geo.setAttribute('position', new THREE.BufferAttribute(bp.position, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(bp.normal, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(bp.color, 3));
  if (bp.smoothNormal) {
    geo.setAttribute('aSmoothNormal', new THREE.BufferAttribute(bp.smoothNormal, 3));
  }
  geo.boundingBox = bp.boundingBox ? bp.boundingBox.clone() : null;
  geo.boundingSphere = bp.boundingSphere ? bp.boundingSphere.clone() : null;
  return geo;
}

function captureSegmentBlueprint(seg: SkierAnimatedSegmentDef): SkierAnimatedSegmentBlueprint {
  return {
    id: seg.id,
    pivot: seg.pivot,
    geo: captureGeometryBlueprint(seg.geo),
    glowGeo: seg.glowGeo ? captureGeometryBlueprint(seg.glowGeo) : undefined,
    glowName: seg.glowName,
  };
}

function instantiateSegmentBlueprint(bp: SkierAnimatedSegmentBlueprint): SkierAnimatedSegmentDef {
  return {
    id: bp.id,
    pivot: bp.pivot,
    geo: instantiateGeometryBlueprint(bp.geo),
    glowGeo: bp.glowGeo ? instantiateGeometryBlueprint(bp.glowGeo) : undefined,
    glowName: bp.glowName,
  };
}

function captureCharacterBlueprint(geos: SkierCharacterGeometries): SkierCharacterBlueprint {
  const anim = geos.animated;
  return {
    leftSkiGeo: captureGeometryBlueprint(geos.leftSkiGeo),
    rightSkiGeo: captureGeometryBlueprint(geos.rightSkiGeo),
    leftLegGeo: captureGeometryBlueprint(geos.leftLegGeo),
    rightLegGeo: captureGeometryBlueprint(geos.rightLegGeo),
    upperBodyGeo: captureGeometryBlueprint(geos.upperBodyGeo),
    headGeo: captureGeometryBlueprint(geos.headGeo),
    leftArmGeo: captureGeometryBlueprint(geos.leftArmGeo),
    rightArmGeo: captureGeometryBlueprint(geos.rightArmGeo),
    headGlowGeo: geos.headGlowGeo ? captureGeometryBlueprint(geos.headGlowGeo) : undefined,
    rightArmGlowGeo: geos.rightArmGlowGeo
      ? captureGeometryBlueprint(geos.rightArmGlowGeo)
      : undefined,
    animated: anim
      ? {
          foxTail: anim.foxTail?.map(captureSegmentBlueprint),
          foxScarf: anim.foxScarf?.map(captureSegmentBlueprint),
          jackalopeUpperScarf: anim.jackalopeUpperScarf?.map(captureSegmentBlueprint),
          jackalopeLowerScarf: anim.jackalopeLowerScarf?.map(captureSegmentBlueprint),
          jackalopeLeftEar: anim.jackalopeLeftEar
            ? captureSegmentBlueprint(anim.jackalopeLeftEar)
            : undefined,
          jackalopeRightEar: anim.jackalopeRightEar
            ? captureSegmentBlueprint(anim.jackalopeRightEar)
            : undefined,
          badgerLantern: anim.badgerLantern
            ? captureSegmentBlueprint(anim.badgerLantern)
            : undefined,
          gnomeHat: anim.gnomeHat?.map(captureSegmentBlueprint),
        }
      : undefined,
  };
}

function instantiateCharacterBlueprint(bp: SkierCharacterBlueprint): SkierCharacterGeometries {
  const anim = bp.animated;
  return {
    leftSkiGeo: instantiateGeometryBlueprint(bp.leftSkiGeo),
    rightSkiGeo: instantiateGeometryBlueprint(bp.rightSkiGeo),
    leftLegGeo: instantiateGeometryBlueprint(bp.leftLegGeo),
    rightLegGeo: instantiateGeometryBlueprint(bp.rightLegGeo),
    upperBodyGeo: instantiateGeometryBlueprint(bp.upperBodyGeo),
    headGeo: instantiateGeometryBlueprint(bp.headGeo),
    leftArmGeo: instantiateGeometryBlueprint(bp.leftArmGeo),
    rightArmGeo: instantiateGeometryBlueprint(bp.rightArmGeo),
    headGlowGeo: bp.headGlowGeo ? instantiateGeometryBlueprint(bp.headGlowGeo) : undefined,
    rightArmGlowGeo: bp.rightArmGlowGeo
      ? instantiateGeometryBlueprint(bp.rightArmGlowGeo)
      : undefined,
    animated: anim
      ? {
          foxTail: anim.foxTail?.map(instantiateSegmentBlueprint),
          foxScarf: anim.foxScarf?.map(instantiateSegmentBlueprint),
          jackalopeUpperScarf: anim.jackalopeUpperScarf?.map(instantiateSegmentBlueprint),
          jackalopeLowerScarf: anim.jackalopeLowerScarf?.map(instantiateSegmentBlueprint),
          jackalopeLeftEar: anim.jackalopeLeftEar
            ? instantiateSegmentBlueprint(anim.jackalopeLeftEar)
            : undefined,
          jackalopeRightEar: anim.jackalopeRightEar
            ? instantiateSegmentBlueprint(anim.jackalopeRightEar)
            : undefined,
          badgerLantern: anim.badgerLantern
            ? instantiateSegmentBlueprint(anim.badgerLantern)
            : undefined,
          gnomeHat: anim.gnomeHat?.map(instantiateSegmentBlueprint),
        }
      : undefined,
  };
}

function markSkierGeometriesAsCache(gfx: GraphicsUtils, geos: SkierCharacterGeometries): void {
  const mark = (geo: THREE.BufferGeometry | undefined): void => {
    if (geo) gfx.markAsCache(geo, geo.name);
  };
  const markSeg = (seg: SkierAnimatedSegmentDef | undefined): void => {
    if (!seg) return;
    mark(seg.geo);
    mark(seg.glowGeo);
  };
  mark(geos.leftSkiGeo);
  mark(geos.rightSkiGeo);
  mark(geos.leftLegGeo);
  mark(geos.rightLegGeo);
  mark(geos.upperBodyGeo);
  mark(geos.headGeo);
  mark(geos.leftArmGeo);
  mark(geos.rightArmGeo);
  mark(geos.headGlowGeo);
  mark(geos.rightArmGlowGeo);
  if (geos.animated) {
    geos.animated.foxTail?.forEach(markSeg);
    geos.animated.foxScarf?.forEach(markSeg);
    geos.animated.jackalopeUpperScarf?.forEach(markSeg);
    geos.animated.jackalopeLowerScarf?.forEach(markSeg);
    markSeg(geos.animated.jackalopeLeftEar);
    markSeg(geos.animated.jackalopeRightEar);
    markSeg(geos.animated.badgerLantern);
    geos.animated.gnomeHat?.forEach(markSeg);
  }
}

function buildSkierCharacterUncached(
  resolved: SkierVariant,
  resolvedPalette: readonly string[],
): SkierCharacterGeometries {
  switch (resolved) {
    case 'fox':
      return buildFoxCharacter(resolvedPalette);
    case 'badger':
      return buildBadgerCharacter(resolvedPalette);
    case 'jackalope':
      return buildJackalopeCharacter(resolvedPalette);
    case 'gnome':
      return buildGnomeCharacter(resolvedPalette);
    case 'nutcracker':
      return buildNutcrackerCharacter(resolvedPalette);
    case 'clockwork':
      return buildClockworkCharacter(resolvedPalette);
  }
}

/**
 * Builds bespoke flat-shaded vertex-colored 3D character geometries with `aSmoothNormal`
 * for the requested folk-tale skier variant, plus optional unlit glow geometries.
 *
 * Uses a bounded CPU blueprint cache (zero-copy `Float32Array` attribute reuse) so repeated
 * character switches construct in `< 1 ms` with zero GPU leaks. When `gfx` is supplied, also
 * caches and marks the GPU `BufferGeometry` set via `GraphicsUtils.markAsCache` scoped to `gfx`.
 */
export function buildSkierCharacterGeometries(
  variant: SkierVariant | string,
  palette?: readonly string[],
  gfx?: GraphicsUtils,
): SkierCharacterGeometries {
  const resolved = resolveSkierVariant(variant);
  const resolvedPalette =
    palette && palette.length > 0 ? palette : DEFAULT_PALETTES[resolved];
  const cacheKey = `${resolved}:${resolvedPalette.join(',')}`;

  if (gfx) {
    let gpuMap = SKIER_GPU_GEOMETRY_CACHE.get(gfx);
    if (!gpuMap) {
      gpuMap = new Map<string, SkierCharacterGeometries>();
      SKIER_GPU_GEOMETRY_CACHE.set(gfx, gpuMap);
    }
    const cachedGpu = gpuMap.get(cacheKey);
    if (cachedGpu) {
      return cachedGpu;
    }

    const geos = buildSkierCharacterGeometries(resolved, resolvedPalette);
    markSkierGeometriesAsCache(gfx, geos);
    gpuMap.set(cacheKey, geos);
    const activeMap = gpuMap;
    geos.upperBodyGeo.addEventListener('dispose', () => {
      if (activeMap.get(cacheKey) === geos) {
        activeMap.delete(cacheKey);
      }
    });
    return geos;
  }

  const cachedBp = SKIER_BLUEPRINT_CACHE.get(cacheKey);
  if (cachedBp) {
    return instantiateCharacterBlueprint(cachedBp);
  }

  const built = buildSkierCharacterUncached(resolved, resolvedPalette);
  if (SKIER_BLUEPRINT_CACHE.size >= MAX_BLUEPRINT_CACHE_ENTRIES) {
    const oldestKey = SKIER_BLUEPRINT_CACHE.keys().next().value;
    if (oldestKey !== undefined) {
      SKIER_BLUEPRINT_CACHE.delete(oldestKey);
    }
  }
  SKIER_BLUEPRINT_CACHE.set(cacheKey, captureCharacterBlueprint(built));
  return built;
}
