import { describe, expect, it } from "@rstest/core";
import { PlaceFragmentCommand } from "../../src/commands/place_fragment_command";
import { getFragmentTemplate } from "../../src/geometry/fragment_templates";
import { MoleculeGraph } from "../../src/molecule_graph";

describe("PlaceFragmentCommand", () => {
  it("keeps implicit counts exposed by getters inside a fragment", () => {
    const graph = new MoleculeGraph();
    class Hydroxyl {
      element = "O";
      x = 0;
      y = 0;
      get hydrogens() {
        return 1;
      }
    }
    const template = {
      ...getFragmentTemplate("oh")!,
      data: { atoms: [new Hydroxyl()], bonds: [] },
    };
    new PlaceFragmentCommand(graph, template, { x: 0, y: 0 }).do();
    expect(graph.getAtom(0).hydrogens).toBe(1);
  });

  it("captures a fragment attachment index exposed by a getter", () => {
    const graph = new MoleculeGraph();
    graph.loadMoleculeData({
      atoms: [{ element: "C", x: 0, y: 0, hydrogens: 4 }],
      bonds: [],
    });
    class Options {
      x = 0;
      y = 0;
      get targetAtom() {
        return 0;
      }
    }
    const template = getFragmentTemplate("oh")!;
    new PlaceFragmentCommand(graph, template, new Options()).do();
    expect(graph.getAtom(0).hydrogens).toBe(3);
    expect(graph.findBondIndex(0, 1)).not.toBeNull();
  });

  it("redoes the original attachment and fragment hydrogen counts", () => {
    const graph = new MoleculeGraph();
    graph.loadMoleculeData({
      atoms: [
        { element: "C", x: 0, y: 0, hydrogens: 4 },
        { element: "N", x: 3, y: 0, hydrogens: 3 },
      ],
      bonds: [],
    });
    const root = { element: "O", x: 0, y: 0, hydrogens: 1 };
    const template = {
      ...getFragmentTemplate("oh")!,
      data: { atoms: [root], bonds: [] },
    };
    const options = { x: 0, y: 0, targetAtom: 0 };
    const command = new PlaceFragmentCommand(graph, template, options);
    const counts = () => graph.getMoleculeData().atoms.map((a) => a.hydrogens);
    command.do();
    expect(counts()).toEqual([3, 3, 1]);
    options.targetAtom = 1;
    root.hydrogens = 0;
    command.undo();
    expect(counts()).toEqual([4, 3]);
    command.do();
    expect(counts()).toEqual([3, 3, 1]);
  });

  it("keeps copied counts and consumes only the attachment at an existing atom", () => {
    const graph = new MoleculeGraph();
    graph.loadMoleculeData({
      atoms: [{ element: "C", x: 0, y: 0, hydrogens: 4 }],
      bonds: [],
    });
    const data = {
      atoms: [
        { element: "C", x: 0, y: 0, hydrogens: 2 },
        { element: "O", x: 1, y: 0, hydrogens: 1 },
      ],
      bonds: [{ i: 0, j: 1, order: 1 }],
    };
    const template = { ...getFragmentTemplate("oh")!, data, rootIndex: 0 };
    const counts = () => graph.getMoleculeData().atoms.map((a) => a.hydrogens);
    const free = new PlaceFragmentCommand(graph, template, { x: 3, y: 0 });
    free.do();
    expect(counts()).toEqual([4, 2, 1]);
    free.undo();
    const attach = new PlaceFragmentCommand(graph, template, {
      x: 0,
      y: 0,
      targetAtom: 0,
    });
    attach.do();
    expect(counts()).toEqual([3, 2, 1]);
    attach.undo();
    expect(counts()).toEqual([4]);
  });

  it("places OH free at the given point", () => {
    const graph = new MoleculeGraph();
    const template = getFragmentTemplate("oh")!;
    const cmd = new PlaceFragmentCommand(graph, template, { x: 2, y: 3 });
    cmd.do();
    const data = graph.getMoleculeData();
    expect(data.atoms).toHaveLength(2);
    expect(data.atoms[0].element).toBe("O");
    expect(data.atoms[0].x).toBeCloseTo(2, 6);
    expect(data.atoms[0].y).toBeCloseTo(3, 6);
    expect(data.bonds).toHaveLength(1);
    cmd.undo();
    expect(graph.getMoleculeData()).toEqual({ atoms: [], bonds: [] });
  });

  it("bond-attaches OH to an existing atom", () => {
    const graph = new MoleculeGraph();
    graph.loadMoleculeData({
      atoms: [{ element: "C", x: 0, y: 0 }],
      bonds: [],
    });
    const template = getFragmentTemplate("oh")!;
    new PlaceFragmentCommand(graph, template, {
      x: 0,
      y: 0,
      targetAtom: 0,
      bondDir: { x: 1, y: 0 },
    }).do();
    const data = graph.getMoleculeData();
    expect(data.atoms.map((a) => a.element)).toEqual(["C", "O", "H"]);
    expect(data.bonds).toHaveLength(2);
    expect(data.bonds.some((b) => b.i === 0 && b.j === 1)).toBe(true);
  });

  it("merge-attaches phenyl so root carbon is not duplicated", () => {
    const graph = new MoleculeGraph();
    graph.loadMoleculeData({
      atoms: [{ element: "C", x: 0, y: 0, hydrogens: 4 }],
      bonds: [],
    });
    const template = getFragmentTemplate("phenyl")!;
    new PlaceFragmentCommand(graph, template, {
      x: 0,
      y: 0,
      targetAtom: 0,
    }).do();
    const data = graph.getMoleculeData();
    // 1 existing + 5 new ring carbons
    expect(data.atoms).toHaveLength(6);
    expect(data.atoms[0].hydrogens).toBe(1);
    expect(data.bonds.length).toBeGreaterThanOrEqual(6);
  });
});
