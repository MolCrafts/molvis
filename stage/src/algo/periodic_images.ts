/**
 * Lattice images in a periodic cell: the bond image columns a too-thin cell
 * needs, the cell's lattice vectors and translations, and a free-boundary
 * point-pair search. Pairing through every image is molrs `imagePairs`.
 *
 * Pure geometry: no pipeline, no renderer.
 */

import { Block, type Box, Frame, NDArray } from "@molcrafts/molvis-core/molrs";
import { SpatialNeighborQuery } from "./neighbor_list";

type Vec3 = [number, number, number];

/**
 * Optional `bonds` columns (`i32`) naming the lattice image a bond reaches:
 * the bond runs from atom i to atom j's position plus `n_a·a + n_b·b +
 * n_c·c`. Bond perception writes them in a cell too thin for the minimum
 * image (molrs `needsImages`), where one atom pair can bond through
 * two images and is listed once per image; the renderer then draws each row
 * to its image instead of the nearest one.
 */
export const BOND_IMAGE_COLUMNS = ["image_a", "image_b", "image_c"] as const;

/** The bond image columns of `bonds`, or `undefined` when it has none. */
export function readBondImages(
  bonds: Block,
): [Int32Array, Int32Array, Int32Array] | undefined {
  if (!BOND_IMAGE_COLUMNS.every((name) => bonds.has(name))) return undefined;
  const [a, b, c] = BOND_IMAGE_COLUMNS.map((name) =>
    Int32Array.from(bonds.copy(name) as ArrayLike<number>),
  );
  return [a, b, c];
}

/** The cell's lattice vectors `a, b, c` in Å (rows), origin removed. */
export function latticeVectors(box: Box): [Vec3, Vec3, Vec3] {
  const unit = NDArray.from(
    Float64Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
    new Uint32Array([4, 3]),
  );
  let cart: Float64Array;
  try {
    const out = box.toCart(unit);
    try {
      cart = Float64Array.from(out.toCopy());
    } finally {
      out.free();
    }
  } finally {
    unit.free();
  }
  const vector = (k: number): Vec3 => [
    cart[3 * k] - cart[0],
    cart[3 * k + 1] - cart[1],
    cart[3 * k + 2] - cart[2],
  ];
  return [vector(1), vector(2), vector(3)];
}

/**
 * Lattice translations `i·a + j·b + k·c` in Å for `|i|, |j|, |k|` up to
 * `range` per axis — by default the 27 of the cell and its neighbours.
 */
export function latticeShifts(
  box: Box,
  range: readonly [number, number, number] = [1, 1, 1],
): number[][] {
  const [a, b, c] = latticeVectors(box);
  const shifts: number[][] = [];
  for (let i = -range[0]; i <= range[0]; i++) {
    for (let j = -range[1]; j <= range[1]; j++) {
      for (let k = -range[2]; k <= range[2]; k++) {
        shifts.push([0, 1, 2].map((d) => i * a[d] + j * b[d] + k * c[d]));
      }
    }
  }
  return shifts;
}

/**
 * Free-boundary pairs of `points` (xyz triples) within `cutoff`, by the
 * neighbour cell list: `visit(p, q, distance)` once per unordered pair.
 */
export function forEachPointPair(
  points: readonly number[],
  cutoff: number,
  visit: (p: number, q: number, distance: number) => void,
): void {
  const m = points.length / 3;
  if (m < 2) return;
  const frame = new Frame();
  const block = new Block();
  block.set(
    "x",
    Float64Array.from({ length: m }, (_, k) => points[3 * k]),
  );
  block.set(
    "y",
    Float64Array.from({ length: m }, (_, k) => points[3 * k + 1]),
  );
  block.set(
    "z",
    Float64Array.from({ length: m }, (_, k) => points[3 * k + 2]),
  );
  frame.set("atoms", block);
  const query = new SpatialNeighborQuery(cutoff, { distSq: true });
  let neighbors: ReturnType<SpatialNeighborQuery["build"]> | undefined;
  try {
    neighbors = query.build(frame);
    const iIdx = neighbors.queryPointIndices();
    const jIdx = neighbors.pointIndices();
    const dSq = neighbors.distSq();
    if (!dSq) throw new Error("neighbor table is missing its distSq column");
    for (let p = 0; p < neighbors.nPairs; p++) {
      visit(iIdx[p], jIdx[p], Math.sqrt(dSq[p]));
    }
  } finally {
    neighbors?.free();
    query.free();
    frame.free();
  }
}
