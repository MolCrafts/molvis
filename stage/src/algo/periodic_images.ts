/**
 * Pairs within a cutoff across a periodic cell, every lattice image listed.
 *
 * A minimum-image neighbour search keeps one image per atom pair. That is
 * every partner while each periodic cell height exceeds twice the cutoff;
 * in a thinner cell one atom can sit within the cutoff of another through
 * two images (cubic SrTiO3, a = 3.9 Å: each O is 1.95 Å from the Ti on
 * both sides of it), and the search drops one. {@link periodicImagePairs}
 * lists them all: it searches, free-boundary, the atoms together with
 * their images in a shell of the cutoff around the cell.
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
 * image ({@link needsExplicitImages}), where one atom pair can bond through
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

/** Perpendicular heights (Å) of the cell between opposite faces. */
function cellHeights(lattice: [Vec3, Vec3, Vec3]): Vec3 {
  const [a, b, c] = lattice;
  const volume = Math.abs(dot(a, cross(b, c)));
  return [
    volume / norm(cross(b, c)),
    volume / norm(cross(c, a)),
    volume / norm(cross(a, b)),
  ];
}

/**
 * Whether a minimum-image search of `cutoff` can miss a partner in `box`:
 * a periodic axis whose cell height is at most twice the cutoff.
 */
export function needsExplicitImages(box: Box, cutoff: number): boolean {
  const pbc = box.pbc();
  const heights = cellHeights(latticeVectors(box));
  return heights.some((h, k) => pbc[k] && h <= 2 * cutoff);
}

/** Pairs within the cutoff, one row per lattice image. */
export interface ImagePairs {
  count: number;
  /** Row of the first atom. */
  i: Uint32Array;
  /** Row of the second atom. */
  j: Uint32Array;
  /** `r_j + n·H − r_i` per pair, xyz triples (Å). */
  disp: Float64Array;
  /**
   * `n`: the lattice translation, in cell vectors, that carries atom j's
   * given position to the image this pair reaches. xyz triples.
   */
  image: Int32Array;
  /** Distance per pair (Å). */
  distance: Float64Array;
}

/**
 * Every pair of rows within `cutoff` (Å) in the periodic `box`, through
 * every lattice image — two rows for an atom pair bonded through two
 * images, and a row for an atom near its own image. Each periodic pair is
 * listed once (`(i, j, n)` and `(j, i, −n)` are the same pair), with
 * `i ≤ j`. Atoms need not be wrapped into the cell.
 */
export function periodicImagePairs(
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  z: ArrayLike<number>,
  box: Box,
  cutoff: number,
): ImagePairs {
  const n = x.length;
  const lattice = latticeVectors(box);
  const pbc = box.pbc();
  const pad = cellHeights(lattice).map((h, k) =>
    pbc[k] ? cutoff / h : 0,
  ) as Vec3;
  const frac = fractional(box, x, y, z);
  // Wrap into [0, 1) on periodic axes; `wrap` is the translation removed.
  const wrap = new Int32Array(3 * n);
  for (let p = 0; p < 3 * n; p++) {
    if (!pbc[p % 3]) continue;
    wrap[p] = Math.floor(frac[p]);
    frac[p] -= wrap[p];
  }

  // The atoms, then their images within `pad` of the cell.
  const owner: number[] = [];
  const shift: number[] = [];
  const points: number[] = [];
  // A wrapped atom's image within `pad` of the cell is at most
  // `floor(pad) + 1` cells away along a periodic axis.
  const range = pad.map((p, k) => (pbc[k] ? Math.floor(p) + 1 : 0));
  const push = (atom: number, s: Vec3) => {
    owner.push(atom);
    shift.push(...s);
    const f = [0, 1, 2].map((d) => frac[3 * atom + d] + s[d]);
    for (let d = 0; d < 3; d++) {
      points.push(
        f[0] * lattice[0][d] + f[1] * lattice[1][d] + f[2] * lattice[2][d],
      );
    }
  };
  for (let atom = 0; atom < n; atom++) push(atom, [0, 0, 0]);
  for (let sa = -range[0]; sa <= range[0]; sa++) {
    for (let sb = -range[1]; sb <= range[1]; sb++) {
      for (let sc = -range[2]; sc <= range[2]; sc++) {
        if (sa === 0 && sb === 0 && sc === 0) continue;
        const s: Vec3 = [sa, sb, sc];
        for (let atom = 0; atom < n; atom++) {
          const inside = s.every((sd, d) => {
            if (!pbc[d]) return true; // never shifted along a free axis
            const f = frac[3 * atom + d] + sd;
            return f >= -pad[d] && f <= 1 + pad[d];
          });
          if (inside) push(atom, s);
        }
      }
    }
  }

  const rows = { i: [] as number[], j: [] as number[], image: [] as number[] };
  const disp: number[] = [];
  const distance: number[] = [];
  const seen = new Set<string>();
  forEachPointPair(points, cutoff, (p, q, d) => {
    if (p >= n && q >= n) return; // two images: listed from an atom
    const [from, to] = p < n ? [p, q] : [q, p];
    let i = owner[from];
    let j = owner[to];
    let s: Vec3 = [shift[3 * to], shift[3 * to + 1], shift[3 * to + 2]];
    let v = [0, 1, 2].map((k) => points[3 * to + k] - points[3 * from + k]);
    // (i, j, s) and (j, i, −s) are one pair: keep i < j, or s > 0 for i = j.
    if (i > j || (i === j && firstNonZero(s) < 0)) {
      [i, j] = [j, i];
      s = s.map((sd) => -sd) as Vec3;
      v = v.map((vd) => -vd);
    }
    // Translation from j's given position, not its wrapped one.
    const image = [0, 1, 2].map(
      (k) => s[k] - wrap[3 * j + k] + wrap[3 * i + k],
    );
    const key = `${i},${j},${image.join(",")}`;
    if (seen.has(key)) return;
    seen.add(key);
    rows.i.push(i);
    rows.j.push(j);
    rows.image.push(...image);
    disp.push(...v);
    distance.push(d);
  });
  return {
    count: rows.i.length,
    i: Uint32Array.from(rows.i),
    j: Uint32Array.from(rows.j),
    disp: Float64Array.from(disp),
    image: Int32Array.from(rows.image),
    distance: Float64Array.from(distance),
  };
}

/** Fractional coordinates of the atoms, xyz triples. */
function fractional(
  box: Box,
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  z: ArrayLike<number>,
): Float64Array {
  const n = x.length;
  const xyz = new Float64Array(3 * n);
  for (let i = 0; i < n; i++) {
    xyz[3 * i] = x[i];
    xyz[3 * i + 1] = y[i];
    xyz[3 * i + 2] = z[i];
  }
  const points = NDArray.from(xyz, new Uint32Array([n, 3]));
  try {
    const frac = box.toFrac(points);
    try {
      return Float64Array.from(frac.toCopy());
    } finally {
      frac.free();
    }
  } finally {
    points.free();
  }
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

function firstNonZero(s: readonly number[]): number {
  return s.find((v) => v !== 0) ?? 0;
}

function cross(a: readonly number[], b: readonly number[]): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function norm(a: readonly number[]): number {
  return Math.hypot(a[0], a[1], a[2]);
}
