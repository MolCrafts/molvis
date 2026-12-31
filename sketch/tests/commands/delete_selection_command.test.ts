import { describe, expect, it } from "@rstest/core";
import { DeleteSelectionCommand } from "../../src/commands/delete_selection_command";
import { MoleculeGraph } from "../../src/molecule_graph";

describe("DeleteSelectionCommand", () => {
  it("credits the original endpoints on redo after the selection is cleared", () => {
    const graph = new MoleculeGraph();
    graph.loadMoleculeData({
      atoms: [
        { element: "O", x: -1, y: 0, hydrogens: 1 },
        { element: "C", x: 0, y: 0, hydrogens: 1 },
        { element: "O", x: 1, y: 0, hydrogens: 0 },
      ],
      bonds: [
        { i: 0, j: 1, order: 1 },
        { i: 1, j: 2, order: 2 },
      ],
    });
    const atoms = [0];
    const bonds = [1];
    const command = new DeleteSelectionCommand(graph, atoms, bonds);
    const counts = () => graph.getMoleculeData().atoms.map((a) => a.hydrogens);
    command.do();
    expect(counts()).toEqual([4, 2]);
    atoms.length = 0;
    bonds.length = 0;
    command.undo();
    expect(counts()).toEqual([1, 1, 0]);
    command.do();
    expect(counts()).toEqual([4, 2]);
  });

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
