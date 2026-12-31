import { expect, it } from "@rstest/core";
import { CompositeCommand } from "../../src/commands/composite_command";
import {
  AddAtomCommand,
  AddBondCommand,
} from "../../src/commands/edit_commands";
import { MoleculeGraph } from "../../src/molecule_graph";

it("replays the original atom and bond after the caller reuses the inputs", () => {
  const graph = new MoleculeGraph();
  graph.loadMoleculeData({
    atoms: [{ element: "C", x: 0, y: 0, hydrogens: 4 }],
    bonds: [],
  });
  const oxygen = { element: "O", x: 1, y: 0, hydrogens: 2 };
  const commands = [
    new AddAtomCommand(graph, oxygen),
    new AddBondCommand(graph, { i: 0, j: 1, order: 1 }),
  ];
  const edit = new CompositeCommand(commands);
  edit.do();
  const after = graph.getMoleculeData();
  expect(after.atoms.map((atom) => atom.hydrogens)).toEqual([3, 1]);
  commands.length = 0;
  oxygen.hydrogens = 0;
  edit.undo();
  expect(graph.atomCount()).toBe(1);
  expect(graph.getAtom(0).hydrogens).toBe(4);
  edit.do();
  expect(graph.getMoleculeData()).toEqual(after);
});
