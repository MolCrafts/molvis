import { expect, it } from "@rstest/core";
import { PlaceBondFromPointCommand } from "../../src/commands/place_bond_from_point_command";
import { MoleculeGraph } from "../../src/molecule_graph";

it("PlaceBondFromPointCommand redoes the hydrogen change on the original snap target", () => {
  const graph = new MoleculeGraph();
  graph.loadMoleculeData({
    atoms: [
      { element: "O", x: 1, y: 0, hydrogens: 2 },
      { element: "N", x: 0, y: 1, hydrogens: 3 },
    ],
    bonds: [],
  });
  const target = { x: 1, y: 0, existingIndex: 0 };
  const command = new PlaceBondFromPointCommand(
    graph,
    0,
    0,
    1,
    0,
    2,
    "C",
    1,
    undefined,
    target,
  );
  const counts = () => graph.getMoleculeData().atoms.map((a) => a.hydrogens);
  command.do();
  expect(counts()).toEqual([0, 3, undefined]);
  target.existingIndex = 1;
  command.undo();
  expect(counts()).toEqual([2, 3]);
  command.do();
  expect(counts()).toEqual([0, 3, undefined]);
});
