import { Depictor } from "@molcrafts/molvis-core/molrs";
import { topologyFrame } from "../topology_frame";
import type { MoleculeData, SketchTopology } from "../types";
import { DEFAULT_BOND_LENGTH } from "./snap";

/**
 * Completes a sketch topology into a sketch document: the fallback used when
 * a frame or topology carries no 2D coordinates of its own.
 *
 * Provided coordinates always win; otherwise every atom is laid out by molrs'
 * `Depictor` (rings as regular polygons, chains as a 120° zigzag, sp centres
 * straight, disconnected species side by side), every bond `bondLength` long.
 */
export class MoleculeLayout {
  private readonly depictor: Depictor;

  /** @throws when `bondLength` is not a finite positive number. */
  constructor(bondLength: number = DEFAULT_BOND_LENGTH) {
    this.depictor = new Depictor(bondLength);
  }

  /**
   * When every atom has a finite `x` and `y` they are kept; otherwise every
   * atom is laid out. Returns new objects; the input is not modified.
   *
   * @throws Error when a bond endpoint is out of range or a self-bond.
   */
  place(topology: SketchTopology): MoleculeData {
    const n = topology.atoms.length;
    for (const bond of topology.bonds) {
      if (
        !Number.isInteger(bond.i) ||
        !Number.isInteger(bond.j) ||
        bond.i < 0 ||
        bond.j < 0 ||
        bond.i >= n ||
        bond.j >= n ||
        bond.i === bond.j
      ) {
        throw new Error(
          `bond (${bond.i}, ${bond.j}) is invalid for ${n} atoms`,
        );
      }
    }
    const provided =
      n > 0 &&
      topology.atoms.every(
        (atom) => Number.isFinite(atom.x) && Number.isFinite(atom.y),
      );
    const [x, y] = provided
      ? [
          topology.atoms.map((atom) => atom.x ?? 0),
          topology.atoms.map((atom) => atom.y ?? 0),
        ]
      : this.depict(topology);
    return {
      atoms: topology.atoms.map((atom, index) => ({
        ...atom,
        x: x[index],
        y: y[index],
      })),
      bonds: topology.bonds.map((bond) => ({ ...bond })),
    };
  }

  private depict(
    topology: SketchTopology,
  ): [ArrayLike<number>, ArrayLike<number>] {
    if (topology.atoms.length === 0) return [[], []];
    const frame = topologyFrame(topology);
    try {
      const flat = this.depictor.layout(frame);
      try {
        const atoms = flat.get("atoms");
        try {
          return [
            atoms.copy("x") as Float64Array,
            atoms.copy("y") as Float64Array,
          ];
        } finally {
          atoms.free();
        }
      } finally {
        flat.free();
      }
    } finally {
      frame.free();
    }
  }
}
