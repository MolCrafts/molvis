import type { MoleculeGraph } from "../molecule_graph";
import type { MoleculeData } from "../types";
import { ReplaceMoleculeCommand } from "./edit_commands";

/** Append a disconnected copy. Import the bonds with the atoms so the copied
 * hydrogen counts survive even when only part of a molecule was selected. */
export class PasteMoleculeCommand extends ReplaceMoleculeCommand {
  constructor(graph: MoleculeGraph, selection: MoleculeData, offset: number) {
    const after = graph.getMoleculeData();
    const first = after.atoms.length;
    for (const atom of selection.atoms) {
      after.atoms.push({ ...atom, x: atom.x + offset, y: atom.y - offset });
    }
    for (const bond of selection.bonds) {
      after.bonds.push({ ...bond, i: first + bond.i, j: first + bond.j });
    }
    super(graph, after);
  }
}
