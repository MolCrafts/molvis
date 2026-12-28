/**
 * Mesh geometry of a strand's bases: each ring a flat slab, joined to the
 * strand by a stick (Mol\* `nucleotide-ring`). One mesh per strand, so a
 * ribosome is a few meshes rather than thousands.
 */

import type { Nucleotide, Point } from "./nucleic";
import type { RibbonMeshData } from "./ribbon_geometry";

/** Å; both follow the ribbon's width scale. */
const SLAB_THICKNESS = 0.36;
const STICK_RADIUS = 0.15;
const STICK_SIDES = 8;

export interface BaseMeshData extends RibbonMeshData {
  /** The strand index of the nucleotide each triangle belongs to. */
  residueOfTriangle: number[];
}

type Rgb = readonly [number, number, number];

interface MeshBuffers {
  positions: number[];
  normals: number[];
  colors: number[];
  indices: number[];
  residueOfTriangle: number[];
}

const sub = (a: Point, b: Point): Point => ({
  x: a.x - b.x,
  y: a.y - b.y,
  z: a.z - b.z,
});
const addScaled = (a: Point, b: Point, k: number): Point => ({
  x: a.x + b.x * k,
  y: a.y + b.y * k,
  z: a.z + b.z * k,
});
const cross = (a: Point, b: Point): Point => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const unit = (a: Point): Point => {
  const length = Math.hypot(a.x, a.y, a.z);
  return length > 1e-8
    ? { x: a.x / length, y: a.y / length, z: a.z / length }
    : { x: 0, y: 0, z: 0 };
};

/** The unit normal a convex polygon winds counter-clockwise about (Newell). */
function polygonNormal(polygon: readonly Point[]): Point {
  const sum = polygon.reduce<Point>(
    (acc, p, i) =>
      addScaled(acc, cross(p, polygon[(i + 1) % polygon.length]), 1),
    { x: 0, y: 0, z: 0 },
  );
  return unit(sum);
}

/** Append one flat convex face, fanned from its first corner. */
function appendFace(
  out: MeshBuffers,
  corners: readonly Point[],
  normal: Point,
  color: Rgb,
  residue: number,
): void {
  const first = out.positions.length / 3;
  for (const p of corners) {
    out.positions.push(p.x, p.y, p.z);
    out.normals.push(normal.x, normal.y, normal.z);
    out.colors.push(color[0], color[1], color[2], 1);
  }
  for (let i = 1; i < corners.length - 1; i++) {
    out.indices.push(first, first + i, first + i + 1);
    out.residueOfTriangle.push(residue);
  }
}

/**
 * Append the prism `polygon` sweeps along `axis` (unit) for `length`. The
 * polygon winds counter-clockwise about the axis.
 */
function appendPrism(
  out: MeshBuffers,
  polygon: readonly Point[],
  axis: Point,
  length: number,
  color: Rgb,
  residue: number,
): void {
  const top = polygon.map((p) => addScaled(p, axis, length));
  appendFace(out, top, axis, color, residue);
  appendFace(
    out,
    [...polygon].reverse(),
    addScaled({ x: 0, y: 0, z: 0 }, axis, -1),
    color,
    residue,
  );
  for (let i = 0; i < polygon.length; i++) {
    const j = (i + 1) % polygon.length;
    const outward = unit(cross(sub(polygon[j], polygon[i]), axis));
    appendFace(
      out,
      [polygon[i], polygon[j], top[j], top[i]],
      outward,
      color,
      residue,
    );
  }
}

/** A regular polygon about `axis`, counter-clockwise, centred on `centre`. */
function circle(centre: Point, axis: Point, radius: number): Point[] {
  const helper =
    Math.abs(axis.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const u = unit(cross(axis, helper));
  const v = cross(axis, u);
  return Array.from({ length: STICK_SIDES }, (_, i) => {
    const angle = (2 * Math.PI * i) / STICK_SIDES;
    return addScaled(
      addScaled(centre, u, radius * Math.cos(angle)),
      v,
      radius * Math.sin(angle),
    );
  });
}

/**
 * The bases of one strand.
 *
 * @param colors One RGB in [0, 1] per nucleotide.
 * @param widthScale Multiplier on the slab thickness and the stick radius.
 */
export function buildBaseGeometry(
  strand: readonly Nucleotide[],
  colors: readonly Rgb[],
  widthScale: number,
): BaseMeshData {
  const out: MeshBuffers = {
    positions: [],
    normals: [],
    colors: [],
    indices: [],
    residueOfTriangle: [],
  };
  const thickness = SLAB_THICKNESS * widthScale;
  strand.forEach((nucleotide, i) => {
    for (const ring of nucleotide.rings) {
      const normal = polygonNormal(ring);
      const bottom = ring.map((p) => addScaled(p, normal, -thickness / 2));
      appendPrism(out, bottom, normal, thickness, colors[i], i);
    }
    if (nucleotide.attach) {
      const along = sub(nucleotide.attach, nucleotide.trace);
      const axis = unit(along);
      appendPrism(
        out,
        circle(nucleotide.trace, axis, STICK_RADIUS * widthScale),
        axis,
        Math.hypot(along.x, along.y, along.z),
        colors[i],
        i,
      );
    }
  });
  return {
    positions: Float32Array.from(out.positions),
    normals: Float32Array.from(out.normals),
    colors: Float32Array.from(out.colors),
    indices: Uint32Array.from(out.indices),
    residueOfTriangle: out.residueOfTriangle,
  };
}
