import { type MoleculeGraph, withHydrogenDelta } from "../molecule_graph";
import { SketchCommand } from "../sketch_command";
import type { MoleculeData } from "../types";

/** Snapshot-based multi-delete of atoms and/or bonds. */
export class DeleteSelectionCommand extends SketchCommand {
  private before: MoleculeData | null = null;
  private readonly atomSet: Set<number>;
  private readonly bondSet: Set<number>;

  constructor(
    private readonly graph: MoleculeGraph,
    atomIndices: number[],
    bondIndices: number[],
  ) {
    super();
    this.atomSet = new Set(atomIndices);
    this.bondSet = new Set(bondIndices);
  }

  do(): void {
    this.before = this.graph.getMoleculeData();
    const data = this.before;
    const atomSet = this.atomSet;
    const bondSet = this.bondSet;
    const atoms = data.atoms.filter((_, i) => !atomSet.has(i));
    const map = new Map<number, number>();
    let ni = 0;
    for (let i = 0; i < data.atoms.length; i++) {
      if (!atomSet.has(i)) map.set(i, ni++);
    }

    const bonds = data.bonds
      .filter((b, idx) => {
        if (!bondSet.has(idx) && !atomSet.has(b.i) && !atomSet.has(b.j)) {
          return true;
        }
        for (const endpoint of [b.i, b.j]) {
          const index = map.get(endpoint);
          if (index !== undefined) {
            atoms[index] = withHydrogenDelta(atoms[index], b.order);
          }
        }
        return false;
      })
      .map((b) => {
        const i = map.get(b.i);
        const j = map.get(b.j);
        if (i === undefined || j === undefined) {
          throw new Error("DeleteSelectionCommand: remapping failed");
        }
        return { ...b, i, j };
      });

    this.graph.replaceAll({ atoms, bonds });
  }

  undo(): void {
    if (this.before) {
      this.graph.replaceAll(this.before);
      this.before = null;
    }
  }
}
