/**
 * Bonds to lattice images: the bond image columns a too-thin cell needs
 * and the cell's lattice vectors that draw them. Pairing through every
 * image is molrs `imagePairs`.
 *
 * Pure geometry: no pipeline, no renderer.
 */

import { type Block, type Box, NDArray } from "@molcrafts/molvis-core/molrs";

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
