import { toDomainUint } from "@molcrafts/molvis-core";
import { Frame, fillAtomicNumbers } from "@molcrafts/molvis-core/molrs";
import type { Bond2D, TopologyAtom } from "./types";

/** The graph part of a sketch molecule; coordinates are not read. */
export interface SketchGraph {
  atoms: readonly Pick<TopologyAtom, "element" | "charge" | "hydrogens">[];
  bonds: readonly Bond2D[];
}

/**
 * A molrs Frame of a sketch graph, for the molrs operations that take a
 * molecule (`Conformer.generate`, `Depictor.layout`).
 *
 * Columns: `atoms.element` (str), `atoms.atomic_number` (filled from it),
 * `atoms.formal_charge` (i64), `atoms.h_count` (u64, only when some atom
 * states it); `bonds.atomi` / `atomj` (u64) and `bond_type` + `bond_number`
 * (u64, the sketch's Kekulé order 1–3). No coordinates. The caller owns and
 * frees the frame.
 *
 * `runtime` names the molrs build to allocate in: a CDN host can load the
 * drawing and the operation consuming the frame from independently bundled
 * WASM instances, and a handle only works in its own.
 */
export function topologyFrame(
  graph: SketchGraph,
  runtime = { Frame, fillAtomicNumbers },
): Frame {
  const frame = new runtime.Frame();
  try {
    const atoms = frame.createBlock("atoms");
    try {
      atoms.set(
        "element",
        graph.atoms.map((atom) => atom.element),
      );
      atoms.set(
        "formal_charge",
        BigInt64Array.from(graph.atoms, (atom) => BigInt(atom.charge ?? 0)),
      );
      if (graph.atoms.some((atom) => atom.hydrogens !== undefined)) {
        atoms.set(
          "h_count",
          toDomainUint(graph.atoms.map((atom) => atom.hydrogens ?? 0)),
        );
      }
    } finally {
      atoms.free();
    }
    if (graph.bonds.length) {
      const bonds = frame.createBlock("bonds");
      try {
        const orders = toDomainUint(graph.bonds.map((bond) => bond.order));
        bonds.set("atomi", toDomainUint(graph.bonds.map((bond) => bond.i)));
        bonds.set("atomj", toDomainUint(graph.bonds.map((bond) => bond.j)));
        bonds.set("bond_type", orders);
        bonds.set("bond_number", orders);
      } finally {
        bonds.free();
      }
    }
    runtime.fillAtomicNumbers(frame);
    return frame;
  } catch (error) {
    frame.free();
    throw error;
  }
}
