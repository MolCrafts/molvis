import { expect, it } from "@rstest/core";
import { PlaceTerminalBondCommand } from "../../src/commands/place_terminal_bond_command";
import { MoleculeGraph } from "../../src/molecule_graph";

it("PlaceTerminalBondCommand keeps a snap index exposed by a getter", () => {
  const graph = new MoleculeGraph();
  graph.loadMoleculeData({
    atoms: [
      { element: "O", x: 1, y: 0, hydrogens: 2 },
      { element: "C", x: 0, y: 0, hydrogens: 4 },
    ],
    bonds: [],
  });
  class Target {
    x = 1;
    y = 0;
    get existingIndex() {
      return 0;
    }
  }
  new PlaceTerminalBondCommand(
    graph,
    1,
    1,
    0,
    1,
    1,
    undefined,
    new Target(),
  ).do();
  expect(graph.atomCount()).toBe(2);
  expect(graph.getAtom(0).hydrogens).toBe(1);
});

it("PlaceTerminalBondCommand redoes the hydrogen change on the original snap target", () => {
  const graph = new MoleculeGraph();
  graph.loadMoleculeData({
    atoms: [
      { element: "O", x: 1, y: 0, hydrogens: 2 },
      { element: "N", x: 0, y: 1, hydrogens: 3 },
      { element: "C", x: 0, y: 0, hydrogens: 4 },
    ],
    bonds: [],
  });
  const target = { x: 1, y: 0, existingIndex: 0 };
  const command = new PlaceTerminalBondCommand(
    graph,
    2,
    1,
    0,
    2,
    1,
    undefined,
    target,
  );
  const counts = () => graph.getMoleculeData().atoms.map((a) => a.hydrogens);
  command.do();
  expect(counts()).toEqual([0, 3, 2]);
  target.existingIndex = 1;
  command.undo();
  expect(counts()).toEqual([2, 3, 4]);
  command.do();
  expect(counts()).toEqual([0, 3, 2]);
});
