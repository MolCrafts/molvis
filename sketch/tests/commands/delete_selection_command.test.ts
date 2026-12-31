import { describe, expect, it } from "@rstest/core";
import { DeleteSelectionCommand } from "../../src/commands/delete_selection_command";
import { MoleculeGraph } from "../../src/molecule_graph";

describe("DeleteSelectionCommand", () => {
  it("credits each lost bond once on the surviving tracked atoms", () => {
    const graph = new MoleculeGraph();
    const before = {
      atoms: [
        { element: "O", x: 0, y: 0, hydrogens: 0 },
        { element: "C", x: 1, y: 0, hydrogens: 1 },
        { element: "N", x: 2, y: 0 },
      ],
      bonds: [
        { i: 0, j: 1, order: 2 },
        { i: 1, j: 2, order: 1 },
      ],
    };
    graph.loadMoleculeData(before);
    const command = new DeleteSelectionCommand(graph, [0], [0, 1]);
    command.do();
    expect(graph.getMoleculeData().atoms.map((atom) => atom.hydrogens)).toEqual(
      [4, undefined],
    );
    command.undo();
    expect(graph.getMoleculeData()).toEqual(before);
  });
});
