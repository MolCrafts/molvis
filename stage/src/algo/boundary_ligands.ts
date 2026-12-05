/**
 * VESTA boundary mode 2 — "Search additional atoms if A1 is included in the
 * boundary" (manual §8.1.2), the default for "Search A2 bonded to A1".
 *
 * A Boundary cluster holds only the atoms inside the drawing boundary, so a
 * cation near a cell face would lose the ligands across it and its
 * coordination polyhedron would be cut. This adds, for every A1 atom of the
 * cluster, the periodic images of its A2 partners that lie outside it. A1
 * atoms outside the boundary are never added.
 *
 * Pure geometry over a Frame: no pipeline, no renderer.
 */

import { AtomSpecies, toDomainUint } from "@molcrafts/molvis-core";
import {
  Block,
  type BoundaryPartners,
  boundaryPartners,
  Frame,
} from "@molcrafts/molvis-core/molrs";
import { viewAtomCoords } from "../io/atom_coords";
import { gatherRows } from "../system/block_rows";
import type { BondPairSpec } from "./bond_pairs";

/**
 * Frame metadata a Boundary step writes on its cluster: the reach (Å) it
 * drew the cell's boundary with. Its presence says the atoms are the content
 * of a drawing boundary on a known lattice, not a free cluster.
 */
export const BOUNDARY_REACH_META = "boundary_reach";

/** Whether `frame` is a Boundary cluster (see {@link BOUNDARY_REACH_META}). */
export function isBoundaryCluster(frame: Frame): boolean {
  return typeof frame.getMeta(BOUNDARY_REACH_META) === "number";
}

/**
 * `frame` (a Boundary cluster on its lattice) with a copy of every A2
 * partner of an A1 atom that lies outside the cluster — every column of the
 * partner's row copied, moved by a lattice vector (molrs
 * `boundaryPartners`). Returns `frame` itself when nothing is missing. An
 * atom of unknown species is neither a centre nor a partner.
 */
export function withBoundaryLigands(
  frame: Frame,
  specs: readonly BondPairSpec[],
): Frame {
  const box = frame.box;
  if (!box || specs.length === 0 || !frame.has("atoms")) return frame;
  const atoms = frame.get("atoms");
  const view = viewAtomCoords(atoms);
  const species = new AtomSpecies(atoms);
  if (!view || !species.has()) return frame;
  // Copied before anything allocates in WASM: growing its memory detaches
  // the views.
  const columns = view.columns;
  const [x, y, z] = [view.x, view.y, view.z].map((v) => Float64Array.from(v));
  const numbers = species.atomicNumbers();
  const kept = numbers.flatMap((n, i) => (n === 0 ? [] : [i]));
  if (kept.length === 0) return frame;

  const search = new Frame();
  const block = new Block();
  block.set(
    "x",
    Float64Array.from(kept, (i) => x[i]),
  );
  block.set(
    "y",
    Float64Array.from(kept, (i) => y[i]),
  );
  block.set(
    "z",
    Float64Array.from(kept, (i) => z[i]),
  );
  block.set("atomic_number", toDomainUint(kept.map((i) => numbers[i])));
  search.set("atoms", block);
  search.box = box;
  let partners: BoundaryPartners | undefined;
  try {
    partners = boundaryPartners(
      search,
      specs.map((s) => s.a1),
      specs.map((s) => s.a2),
      Float64Array.from(specs, (s) => s.min),
      Float64Array.from(specs, (s) => s.max),
    );
    if (partners.count === 0) return frame;
    const sources = Array.from(partners.sources(), (k) => kept[k]);
    return withRows(frame, atoms, columns, sources, partners.positions());
  } finally {
    partners?.free();
    search.free();
  }
}

/** `frame` with the atoms block extended by copies of `sources` at `xyz`. */
function withRows(
  frame: Frame,
  atoms: Block,
  columns: { x: string; y: string; z: string },
  sources: readonly number[],
  xyz: ArrayLike<number>,
): Frame {
  const n = atoms.nRows;
  const rows = [...Array.from({ length: n }, (_, i) => i), ...sources];
  const block = new Block();
  gatherRows(atoms, block, rows);
  for (const [d, name] of [columns.x, columns.y, columns.z].entries()) {
    const values = Float64Array.from(atoms.view(name) as Float64Array);
    const column = new Float64Array(rows.length);
    column.set(values);
    for (let k = 0; k < sources.length; k++) column[n + k] = xyz[3 * k + d];
    block.set(name, column);
  }

  const result = new Frame();
  result.set("atoms", block);
  for (const name of frame.keys()) {
    if (name !== "atoms") result.set(name, frame.get(name));
  }
  for (const key of frame.metaKeys()) {
    const value = frame.getMeta(key);
    if (value !== undefined) result.setMeta(key, value);
  }
  const box = frame.box;
  if (box) result.box = box;
  return result;
}
