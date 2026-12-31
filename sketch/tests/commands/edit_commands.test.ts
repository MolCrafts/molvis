import { CommandManager } from "@molcrafts/molvis-core/command";
import { SmilesIr } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import {
  AddAtomCommand,
  AddBondCommand,
  RemoveAtomCommand,
  RemoveBondCommand,
  ReplaceMoleculeCommand,
} from "../../src/commands/edit_commands";
import { MoleculeGraph } from "../../src/molecule_graph";

describe("edit commands", () => {
  it("redoes each hydrogen change when a caller reuses a bond object", async () => {
    const graph = new MoleculeGraph();
    graph.loadMoleculeData({
      atoms: [
        { element: "C", x: 0, y: 0, hydrogens: 4 },
        { element: "O", x: 1, y: 0, hydrogens: 2 },
        { element: "O", x: -1, y: 0, hydrogens: 2 },
      ],
      bonds: [],
    });
    const history = new CommandManager({ events: { emit: () => {} } });
    const counts = () => graph.getMoleculeData().atoms.map((a) => a.hydrogens);
    const bond = { i: 0, j: 1, order: 1 };
    await history.execute(new AddBondCommand(graph, bond));
    expect(counts()).toEqual([3, 1, 2]);
    bond.i = 2;
    bond.j = 0;
    bond.order = 2;
    await history.execute(new AddBondCommand(graph, bond));
    expect(counts()).toEqual([1, 1, 0]);

    await history.undo();
    expect(counts()).toEqual([3, 1, 2]);
    await history.undo();
    expect(counts()).toEqual([4, 2, 2]);
    await history.redo();
    expect(counts()).toEqual([3, 1, 2]);
    await history.redo();
    expect(counts()).toEqual([1, 1, 0]);
  });

  it("exports the edited counts after bonding imported methanol to methane", async () => {
    const graph = new MoleculeGraph();
    const smiles = SmilesIr.parse("[CH3][OH].[CH4]");
    const frame = smiles.toFrame();
    try {
      graph.fromFrame(frame);
    } finally {
      frame.free();
      smiles.free();
    }
    const counts = () => graph.getMoleculeData().atoms.map((a) => a.hydrogens);
    expect(counts()).toEqual([3, 1, 4]);
    const history = new CommandManager({ events: { emit: () => {} } });
    await history.execute(new AddBondCommand(graph, { i: 1, j: 2, order: 1 }));
    expect(counts()).toEqual([3, 0, 3]);
    const edited = graph.toFrame();
    try {
      const column = edited.get("atoms").copy("h_count") as BigUint64Array;
      expect(Array.from(column)).toEqual([3n, 0n, 3n]);
    } finally {
      edited.free();
    }
    await history.execute(new RemoveBondCommand(graph, 1));
    expect(counts()).toEqual([3, 1, 4]);
    await history.undo();
    expect(counts()).toEqual([3, 0, 3]);
    await history.redo();
    expect(counts()).toEqual([3, 1, 4]);
  });

  it("undoes a clamped double bond exactly and skips untracked atoms", async () => {
    const graph = new MoleculeGraph();
    const before = {
      atoms: [
        { element: "N", x: 0, y: 0, hydrogens: 1 },
        { element: "C", x: 1, y: 0, hydrogens: 3 },
        { element: "O", x: 2, y: 0 },
      ],
      bonds: [{ i: 1, j: 2, order: 1 }],
    };
    graph.loadMoleculeData(before);
    const history = new CommandManager({ events: { emit: () => {} } });
    const counts = () => graph.getMoleculeData().atoms.map((a) => a.hydrogens);
    await history.execute(new AddBondCommand(graph, { i: 0, j: 1, order: 2 }));
    expect(counts()).toEqual([0, 1, undefined]);
    expect(() =>
      new AddBondCommand(graph, { i: 1, j: 0, order: 1 }).do(),
    ).toThrow(/duplicate bond/);
    expect(counts()).toEqual([0, 1, undefined]);
    await history.undo();
    expect(graph.getMoleculeData()).toEqual(before);
    await history.redo();
    expect(counts()).toEqual([0, 1, undefined]);
    await history.execute(new RemoveAtomCommand(graph, 1));
    expect(counts()).toEqual([2, undefined]);
    await history.undo();
    expect(counts()).toEqual([0, 1, undefined]);
    await history.redo();
    expect(counts()).toEqual([2, undefined]);
  });

  it("external edits capture their input and keep undo/redo reversible", async () => {
    const graph = new MoleculeGraph();
    const history = new CommandManager({ events: { emit: () => {} } });
    await history.execute(
      new AddAtomCommand(graph, { element: "C", x: 1, y: 2 }),
    );
    const data = { atoms: [{ element: "O", x: 3, y: 4 }], bonds: [] };
    const command = new ReplaceMoleculeCommand(graph, data);
    data.atoms[0].element = "N";
    await history.execute(command);
    expect(graph.getAtom(0).element).toBe("O");
    await history.undo();
    expect(graph.getAtom(0)).toEqual({ element: "C", x: 1, y: 2 });
    await history.redo();
    expect(graph.getAtom(0).element).toBe("O");
    await history.undo();
    await history.undo();
    expect(graph.atomCount()).toBe(0);
  });
  it("AddAtom do/undo restores atom count", async () => {
    const g = new MoleculeGraph();
    const h = new CommandManager({ events: { emit: () => {} } });
    await h.execute(new AddAtomCommand(g, { element: "O", x: 0, y: 0 }));
    expect(g.atomCount()).toBe(1);
    await h.undo();
    expect(g.atomCount()).toBe(0);
    await h.redo();
    expect(g.getMoleculeData().atoms[0].element).toBe("O");
  });

  it("AddBond do/undo restores bonds", async () => {
    const g = new MoleculeGraph();
    const h = new CommandManager({ events: { emit: () => {} } });
    await h.execute(new AddAtomCommand(g, { element: "C", x: 0, y: 0 }));
    await h.execute(new AddAtomCommand(g, { element: "O", x: 1, y: 0 }));
    await h.execute(new AddBondCommand(g, { i: 0, j: 1, order: 2 }));
    expect(g.bondCount()).toBe(1);
    expect(g.getMoleculeData().bonds[0].order).toBe(2);
    await h.undo();
    expect(g.bondCount()).toBe(0);
    await h.redo();
    expect(g.bondCount()).toBe(1);
  });

  it("RemoveAtom deletes incident bonds and remaps indices", async () => {
    const g = new MoleculeGraph();
    g.loadMoleculeData({
      atoms: [
        { element: "C", x: 0, y: 0 },
        { element: "O", x: 1, y: 0 },
        { element: "N", x: 2, y: 0 },
      ],
      bonds: [
        { i: 0, j: 1, order: 1 },
        { i: 1, j: 2, order: 1 },
      ],
    });
    const h = new CommandManager({ events: { emit: () => {} } });
    await h.execute(new RemoveAtomCommand(g, 1));
    const data = g.getMoleculeData();
    expect(data.atoms.map((a) => a.element)).toEqual(["C", "N"]);
    expect(data.bonds).toEqual([]);
    await h.undo();
    expect(g.getMoleculeData().atoms.map((a) => a.element)).toEqual([
      "C",
      "O",
      "N",
    ]);
    expect(g.bondCount()).toBe(2);
  });

  it("RemoveBond do/undo restores bond at index", async () => {
    const g = new MoleculeGraph();
    g.loadMoleculeData({
      atoms: [
        { element: "C", x: 0, y: 0 },
        { element: "C", x: 1, y: 0 },
        { element: "C", x: 2, y: 0 },
      ],
      bonds: [
        { i: 0, j: 1, order: 1 },
        { i: 1, j: 2, order: 1 },
      ],
    });
    const h = new CommandManager({ events: { emit: () => {} } });
    await h.execute(new RemoveBondCommand(g, 0));
    expect(g.bondCount()).toBe(1);
    expect(g.getMoleculeData().bonds[0]).toEqual({ i: 1, j: 2, order: 1 });
    await h.undo();
    expect(g.bondCount()).toBe(2);
    expect(g.getMoleculeData().bonds[0]).toEqual({ i: 0, j: 1, order: 1 });
  });

  it("AddBond rejects self-bond and bad index", async () => {
    const g = new MoleculeGraph();
    g.loadMoleculeData({
      atoms: [{ element: "C", x: 0, y: 0 }],
      bonds: [],
    });
    expect(() =>
      new AddBondCommand(g, { i: 0, j: 0, order: 1 }).do(),
    ).toThrow();
    expect(() =>
      new AddBondCommand(g, { i: 0, j: 1, order: 1 }).do(),
    ).toThrow();
  });
});
