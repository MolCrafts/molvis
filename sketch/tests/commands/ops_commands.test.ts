import { CommandManager } from "@molcrafts/molvis-core/command";
import { describe, expect, it } from "@rstest/core";
import {
  AdjustAtomChargeCommand,
  ClearDocumentCommand,
  CycleBondOrderCommand,
  MoveSelectionCommand,
  PlaceRingCommand,
  SetAtomElementCommand,
  SetBondOrderCommand,
  SetBondStereoCommand,
} from "../../src/commands/ops_commands";
import { buildRingTemplate } from "../../src/geometry/ring_template";
import { DEFAULT_BOND_LENGTH } from "../../src/geometry/snap";
import { MoleculeGraph } from "../../src/molecule_graph";

describe("ops commands", () => {
  it("adjusts both counts by the order difference and undoes clamping", async () => {
    const graph = new MoleculeGraph();
    graph.loadMoleculeData({
      atoms: [
        { element: "C", x: 0, y: 0, hydrogens: 3 },
        { element: "O", x: 1, y: 0, hydrogens: 1 },
      ],
      bonds: [{ i: 0, j: 1, order: 1 }],
    });
    const history = new CommandManager({ events: { emit: () => {} } });
    const counts = () => graph.getMoleculeData().atoms.map((a) => a.hydrogens);
    await history.execute(new SetBondOrderCommand(graph, 0, 3));
    expect(counts()).toEqual([1, 0]);
    await history.undo();
    expect(counts()).toEqual([3, 1]);
    await history.redo();
    expect(counts()).toEqual([1, 0]);
    await history.execute(new CycleBondOrderCommand(graph, 0));
    expect(counts()).toEqual([3, 2]);
    await history.execute(new CycleBondOrderCommand(graph, 0));
    expect(counts()).toEqual([2, 1]);
    await history.execute(new SetBondOrderCommand(graph, 0, 1));
    expect(counts()).toEqual([3, 2]);
    await history.undo();
    await history.undo();
    await history.undo();
    expect(counts()).toEqual([1, 0]);
  });

  it("drops a count only when the element changes", async () => {
    const graph = new MoleculeGraph();
    const atom = { element: "O", x: 0, y: 0, hydrogens: 1, charge: -1 };
    graph.loadMoleculeData({ atoms: [atom], bonds: [] });
    const history = new CommandManager({ events: { emit: () => {} } });
    await history.execute(new SetAtomElementCommand(graph, 0, "O"));
    expect(graph.getAtom(0)).toEqual(atom);
    await history.execute(new SetAtomElementCommand(graph, 0, "C"));
    expect(graph.getAtom(0)).toEqual({ element: "C", x: 0, y: 0, charge: -1 });
    await history.undo();
    expect(graph.getAtom(0)).toEqual(atom);
    await history.redo();
    expect(graph.getAtom(0).hydrogens).toBeUndefined();
  });

  it("PlaceRingCommand places 6 atoms for benzene with alternating double bonds", async () => {
    const g = new MoleculeGraph();
    const h = new CommandManager({ events: { emit: () => {} } });
    await h.execute(new PlaceRingCommand(g, 6, 0, 0, undefined, "benzene"));
    expect(g.atomCount()).toBe(6);
    expect(g.bondCount()).toBe(6);
    const orders = g.getMoleculeData().bonds.map((b) => b.order);
    // Kekulé: 2,1,2,1,2,1
    expect(orders).toEqual([2, 1, 2, 1, 2, 1]);
    await h.undo();
    expect(g.atomCount()).toBe(0);
  });

  it("alternates around a shared single bond and preserves its stereo", () => {
    const g = new MoleculeGraph();
    const { vertices } = buildRingTemplate(6, 0, 0, DEFAULT_BOND_LENGTH);
    g.loadMoleculeData({
      atoms: vertices.slice(0, 2).map((v) => ({ ...v, element: "C" })),
      bonds: [{ i: 1, j: 0, order: 1, stereo: "up" }],
    });
    const before = g.getMoleculeData();
    const command = new PlaceRingCommand(g, 6, 0, 0, undefined, "benzene");
    command.do();
    expect(g.atomCount()).toBe(6);
    expect(g.getBond(0)).toEqual(before.bonds[0]);
    expect(g.getMoleculeData().bonds.map((b) => b.order)).toEqual([
      1, 2, 1, 2, 1, 2,
    ]);
    command.undo();
    expect(g.getMoleculeData()).toEqual(before);

    new PlaceRingCommand(g, 6, 0, 0, undefined, "aliphatic").do();
    expect(g.getMoleculeData().bonds.map((b) => b.order)).toEqual([
      1, 1, 1, 1, 1, 1,
    ]);
  });

  for (const { name, ring, order } of [
    { name: "ethane", ring: false, order: 1 },
    { name: "a benzene single bond", ring: true, order: 1 },
    { name: "a benzene double bond", ring: true, order: 2 },
  ]) {
    it(`fuses benzene onto ${name} with implicit hydrogens from SMILES`, () => {
      const g = new MoleculeGraph();
      // The right edge (vertices 1 and 2) is shared by the new hexagon.
      const { vertices, edges } = buildRingTemplate(
        6,
        0,
        0,
        DEFAULT_BOND_LENGTH,
      );
      g.loadMoleculeData({
        atoms: (ring ? vertices : vertices.slice(1, 3)).map((v) => ({
          ...v,
          element: "C",
          hydrogens: ring ? 1 : 3,
        })),
        bonds: ring
          ? edges.map(([i, j], k) => ({
              i,
              j,
              order: k % 2 ? order : 3 - order,
            }))
          : [{ i: 0, j: 1, order }],
      });
      const before = g.getMoleculeData();
      const command = new PlaceRingCommand(
        g,
        6,
        Math.sqrt(3) * DEFAULT_BOND_LENGTH,
        0,
        undefined,
        "benzene",
      );
      command.do();
      const { atoms, bonds } = g.getMoleculeData();
      expect(atoms).toHaveLength(ring ? 10 : 6);
      expect(bonds).toHaveLength(ring ? 11 : 6);
      expect(bonds.slice(0, before.bonds.length)).toEqual(before.bonds);
      for (const [index, atom] of atoms.entries()) {
        const incident = bonds.filter((b) => b.i === index || b.j === index);
        expect(incident.filter((b) => b.order === 2)).toHaveLength(1);
        const valence = incident.reduce((sum, b) => sum + b.order, 0);
        expect(valence + (atom.hydrogens ?? 0)).toBeLessThanOrEqual(4);
        if (ring && index < 6 && index !== 1 && index !== 2) {
          expect(atom).toEqual(before.atoms[index]);
        }
      }
      command.undo();
      expect(g.getMoleculeData()).toEqual(before);
    });
  }

  for (const order of [2, 3]) {
    it(`distinguishes implicit hydrogens from an outside bond of order ${order}`, () => {
      const g = new MoleculeGraph();
      g.loadMoleculeData({
        atoms: [
          { element: "C", x: 0, y: -DEFAULT_BOND_LENGTH, hydrogens: 4 - order },
          {
            element: order === 2 ? "O" : "N",
            x: 0,
            y: -2 * DEFAULT_BOND_LENGTH,
          },
        ],
        bonds: [{ i: 0, j: 1, order }],
      });
      const before = g.getMoleculeData();
      const command = new PlaceRingCommand(g, 6, 0, 0, undefined, "benzene");
      if (order === 3) {
        expect(() => command.do()).toThrow(/valence/);
      } else {
        command.do();
        expect(g.atomCount()).toBe(7);
        expect(g.getAtom(0).hydrogens ?? 0).toBe(0);
        const { bonds } = g.getMoleculeData();
        expect(bonds.filter((b) => b.order === 2)).toHaveLength(3);
        expect(
          bonds.filter((b) => b.i === 0 || b.j === 0).map((b) => b.order),
        ).toEqual([2, 1, 1]);
        command.undo();
      }
      expect(g.getMoleculeData()).toEqual(before);
    });
  }

  it("fits doubles on both sides of two opposite carbonyl carbons", () => {
    const g = new MoleculeGraph();
    g.loadMoleculeData({
      atoms: [
        { element: "C", x: 0, y: -1 },
        { element: "O", x: 0, y: -2 },
        { element: "C", x: 0, y: 1 },
        { element: "O", x: 0, y: 2 },
      ],
      bonds: [
        { i: 0, j: 1, order: 2 },
        { i: 2, j: 3, order: 2 },
      ],
    });
    new PlaceRingCommand(g, 6, 0, 0, undefined, "benzene").do();
    expect(g.atomCount()).toBe(8);
    expect(g.getMoleculeData().bonds.map((b) => b.order)).toEqual([
      2, 2, 1, 2, 1, 1, 2, 1,
    ]);
  });

  it("CycleBondOrderCommand cycles 1→2→3→1 and clears stereo", async () => {
    const g = new MoleculeGraph();
    g.loadMoleculeData({
      atoms: [
        { element: "C", x: 0, y: 0 },
        { element: "C", x: 1, y: 0 },
      ],
      bonds: [{ i: 0, j: 1, order: 1, stereo: "up" }],
    });
    const h = new CommandManager({ events: { emit: () => {} } });
    await h.execute(new CycleBondOrderCommand(g, 0));
    expect(g.getBond(0).order).toBe(2);
    expect(g.getBond(0).stereo).toBe("none");
    await h.execute(new CycleBondOrderCommand(g, 0));
    expect(g.getBond(0).order).toBe(3);
    await h.execute(new CycleBondOrderCommand(g, 0));
    expect(g.getBond(0).order).toBe(1);
    await h.undo();
    expect(g.getBond(0).order).toBe(3);
    await h.undo();
    await h.undo();
    expect(g.getBond(0)).toMatchObject({ order: 1, stereo: "up" });
  });

  it("SetBondStereoCommand only on single bonds", async () => {
    const g = new MoleculeGraph();
    g.loadMoleculeData({
      atoms: [
        { element: "C", x: 0, y: 0 },
        { element: "C", x: 1, y: 0 },
      ],
      bonds: [{ i: 0, j: 1, order: 1 }],
    });
    new SetBondStereoCommand(g, 0, "down").do();
    expect(g.getBond(0).stereo).toBe("down");
  });

  it("reapplying a wedge flips its direction and undo restores endpoints", async () => {
    const g = new MoleculeGraph();
    g.loadMoleculeData({
      atoms: [
        { element: "C", x: 0, y: 0 },
        { element: "N", x: 1, y: 0 },
      ],
      bonds: [{ i: 0, j: 1, order: 1, stereo: "up" }],
    });
    const h = new CommandManager({ events: { emit: () => {} } });
    await h.execute(new SetBondStereoCommand(g, 0, "up"));
    expect(g.getBond(0)).toEqual({
      i: 1,
      j: 0,
      order: 1,
      stereo: "up",
    });
    await h.undo();
    expect(g.getBond(0)).toEqual({
      i: 0,
      j: 1,
      order: 1,
      stereo: "up",
    });
  });

  it("sets atom element and explicit bond order with undo symmetry", async () => {
    const g = new MoleculeGraph();
    g.loadMoleculeData({
      atoms: [
        { element: "C", x: 0, y: 0 },
        { element: "C", x: 1, y: 0 },
      ],
      bonds: [{ i: 0, j: 1, order: 1, stereo: "up" }],
    });
    const h = new CommandManager({ events: { emit: () => {} } });
    await h.execute(new SetAtomElementCommand(g, 0, "N"));
    await h.execute(new SetBondOrderCommand(g, 0, 2));
    expect(g.getAtom(0).element).toBe("N");
    expect(g.getBond(0)).toEqual({
      i: 0,
      j: 1,
      order: 2,
      stereo: "none",
    });
    await h.undo();
    expect(g.getBond(0)).toEqual({
      i: 0,
      j: 1,
      order: 1,
      stereo: "up",
    });
    await h.undo();
    expect(g.getAtom(0).element).toBe("C");
  });

  it("AdjustAtomChargeCommand 0→+1→+2→+1", async () => {
    const g = new MoleculeGraph();
    g.loadMoleculeData({
      atoms: [{ element: "N", x: 0, y: 0 }],
      bonds: [],
    });
    const h = new CommandManager({ events: { emit: () => {} } });
    await h.execute(new AdjustAtomChargeCommand(g, 0, 1));
    await h.execute(new AdjustAtomChargeCommand(g, 0, 1));
    expect(g.getAtom(0).charge).toBe(2);
    await h.execute(new AdjustAtomChargeCommand(g, 0, -1));
    expect(g.getAtom(0).charge).toBe(1);
  });

  it("MoveSelectionCommand undo restores coords", async () => {
    const g = new MoleculeGraph();
    g.loadMoleculeData({
      atoms: [
        { element: "C", x: 0, y: 0 },
        { element: "C", x: 1, y: 0 },
      ],
      bonds: [],
    });
    const h = new CommandManager({ events: { emit: () => {} } });
    await h.execute(new MoveSelectionCommand(g, [0, 1], 1, 0));
    expect(g.getAtom(0).x).toBeCloseTo(1, 8);
    await h.undo();
    expect(g.getAtom(0).x).toBeCloseTo(0, 8);
  });

  it("ClearDocumentCommand empties and undoes", async () => {
    const g = new MoleculeGraph();
    g.loadMoleculeData({
      atoms: [{ element: "C", x: 0, y: 0 }],
      bonds: [],
    });
    const h = new CommandManager({ events: { emit: () => {} } });
    await h.execute(new ClearDocumentCommand(g));
    expect(g.atomCount()).toBe(0);
    await h.undo();
    expect(g.atomCount()).toBe(1);
  });
});
