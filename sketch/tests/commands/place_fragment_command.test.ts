import { CommandManager } from "@molcrafts/molvis-core/command";
import { describe, expect, it } from "@rstest/core";
import { AddAtomCommand } from "../../src/commands/edit_commands";
import { PlaceFragmentCommand } from "../../src/commands/place_fragment_command";
import {
  type FragmentTemplate,
  getFragmentTemplate,
} from "../../src/geometry/fragment_templates";
import { DEFAULT_BOND_LENGTH } from "../../src/geometry/snap";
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

const amidinium: FragmentTemplate = {
  id: "amidinium",
  label: "Amidinium",
  category: "groups",
  rootIndex: 1,
  attachMode: "bond",
  data: {
    atoms: [
      { element: "N", x: 2, y: 3, hydrogens: 2, charge: 1, color: "#aa1100" },
      {
        element: "C",
        x: 1,
        y: 3,
        label: "¹³C",
        port: "<",
        hydrogens: 0,
        color: "#223344",
      },
      {
        element: "N",
        x: 0.5,
        y: 2.125,
        label: "¹⁵N",
        hydrogens: 2,
        port: "$R",
        color: "#cc2200",
      },
    ],
    bonds: [
      { i: 1, j: 0, order: 2, color: "#114488" },
      { i: 2, j: 1, order: 1, stereo: "down", color: "#228855" },
    ],
  },
};

describe("custom fragment placement", () => {
  it("preserves atom and bond properties exposed by template class getters", () => {
    class Nitrogen {
      element = "N";
      x = 1;
      y = 0;
      get label() {
        return "¹⁵N";
      }
      get charge() {
        return 1;
      }
      get hydrogens() {
        return 3;
      }
      get port() {
        return "$R";
      }
      get color() {
        return "#114488";
      }
    }
    class Wedge {
      i = 0;
      j = 1;
      order = 1;
      get stereo() {
        return "up" as const;
      }
      get color() {
        return "#228855";
      }
    }
    const data = {
      atoms: [{ element: "C", x: 0, y: 0 }, new Nitrogen()],
      bonds: [new Wedge()],
    };
    const original = new MoleculeGraph();
    original.loadMoleculeData(data);
    const graph = new MoleculeGraph();
    const template = { ...amidinium, rootIndex: 0, data };
    new PlaceFragmentCommand(graph, template, { x: 0, y: 0 }).do();
    expect(graph.getMoleculeData()).toEqual(original.getMoleculeData());
  });

  it("redoes the same placement after the caller reuses the template and options", () => {
    const graph = new MoleculeGraph();
    graph.addAtomInternal({ element: "O", x: 0, y: 0 });
    const before = graph.getMoleculeData();
    const history = new CommandManager({ events: { emit: () => {} } });
    const template = structuredClone(amidinium);
    const options = { x: 0, y: 0, targetAtom: 0, bondDir: { x: 1, y: 0 } };
    history.execute(new PlaceFragmentCommand(graph, template, options));
    const placed = graph.getMoleculeData();

    template.data.atoms[2].label = "N";
    template.data.bonds[1].stereo = "up";
    options.bondDir.x = -1;
    history.undo();
    expect(graph.getMoleculeData()).toEqual(before);
    history.redo();
    expect(graph.getMoleculeData()).toEqual(placed);
  });

  for (const mode of ["free", "merge", "bond"] as const) {
    it(`re-executes a ${mode} placement on the current drawing after redo is discarded`, () => {
      const graph = new MoleculeGraph();
      const history = new CommandManager({ events: { emit: () => {} } });
      const template = structuredClone(amidinium);
      if (mode === "merge") template.attachMode = "merge";
      const options = {
        x: 1,
        y: 2,
        targetAtom: mode === "free" ? undefined : 0,
      };
      const command = new PlaceFragmentCommand(graph, template, options);
      history.execute(new AddAtomCommand(graph, { element: "C", x: 0, y: 0 }));
      history.execute(command);
      history.undo();
      history.undo();

      const replacement = { element: "O", x: 4, y: 5 };
      history.execute(new AddAtomCommand(graph, replacement));
      expect(history.canRedo()).toBe(false);
      const before = graph.getMoleculeData();
      history.execute(command);
      expect(graph.getAtom(0)).toEqual(replacement);
      const expected = new MoleculeGraph();
      expected.loadMoleculeData(before);
      new PlaceFragmentCommand(expected, template, options).do();
      expect(graph.getMoleculeData()).toEqual(expected.getMoleculeData());
      history.undo();
      expect(graph.getMoleculeData()).toEqual(before);
    });
  }

  for (const attachMode of ["merge", "bond"] as const) {
    it(`rejects a missing target when re-executing a ${attachMode} placement`, () => {
      const graph = new MoleculeGraph();
      const history = new CommandManager({ events: { emit: () => {} } });
      const command = new PlaceFragmentCommand(
        graph,
        { ...amidinium, attachMode },
        {
          x: 0,
          y: 0,
          targetAtom: 0,
        },
      );
      history.execute(new AddAtomCommand(graph, { element: "C", x: 0, y: 0 }));
      history.execute(command);
      history.undo();
      history.undo();
      history.clearHistory();
      expect(() => history.execute(command)).toThrow();
      expect(graph.getMoleculeData()).toEqual({ atoms: [], bonds: [] });
      expect(history.canUndo()).toBe(false);
    });
  }

  for (const [mode, x, y] of [
    ["free", -1, 2],
    ["merge", 4, -2],
    ["bond", 4 - 0.6 * DEFAULT_BOND_LENGTH, -2 + 0.8 * DEFAULT_BOND_LENGTH],
  ] as const) {
    it(`preserves chemistry and artwork in one reversible ${mode} edit`, () => {
      const graph = new MoleculeGraph();
      const before = {
        atoms: [
          { element: "C", x: 4, y: -2, label: "R", color: "#112233" },
          { element: "C", x: 5, y: -2 },
        ],
        bonds: [{ i: 0, j: 1, order: 1 }],
      };
      graph.loadMoleculeData(before);
      const history = new CommandManager({ events: { emit: () => {} } });
      const template = structuredClone(amidinium);
      if (mode === "merge") template.attachMode = "merge";
      history.execute(
        new PlaceFragmentCommand(graph, template, {
          x: -1,
          y: 2,
          targetAtom: mode === "free" ? undefined : 0,
          bondDir: { x: -3, y: 4 },
        }),
      );

      const after = graph.getMoleculeData();
      const root = mode === "merge" ? 0 : 3;
      const [iminium, carbon, amine] = amidinium.data.atoms;
      const expected = [
        ...before.atoms,
        { ...iminium, x: x + 1, y },
        ...(mode === "merge" ? [] : [{ ...carbon, x, y }]),
        { ...amine, x: x - 0.5, y: y - 0.875 },
      ];
      expect(after.atoms).toHaveLength(expected.length);
      expected.forEach(({ x, y, ...fields }, index) => {
        const { x: px, y: py, ...actual } = after.atoms[index];
        expect(actual).toEqual(fields);
        expect(px).toBeCloseTo(x, 9);
        expect(py).toBeCloseTo(y, 9);
      });
      expect(after.bonds).toEqual([
        ...before.bonds,
        ...(mode === "bond" ? [{ i: 0, j: root, order: 1 }] : []),
        { ...amidinium.data.bonds[0], i: root, j: 2 },
        { ...amidinium.data.bonds[1], i: mode === "merge" ? 3 : 4, j: root },
      ]);
      expect(template.data).toEqual(amidinium.data);
      history.undo();
      expect(graph.getMoleculeData()).toEqual(before);
      expect(history.canUndo()).toBe(false);
      history.redo();
      expect(graph.getMoleculeData()).toEqual(after);
    });
  }

  it("overrides only inserted colors, including the attachment bond", () => {
    const graph = new MoleculeGraph();
    const target = { element: "N", x: 1, y: 2, color: "#aa5555" };
    graph.addAtomInternal(target);
    const color = "#009988";
    new PlaceFragmentCommand(graph, structuredClone(amidinium), {
      x: 0,
      y: 0,
      targetAtom: 0,
      color,
    }).do();
    const { atoms, bonds } = graph.getMoleculeData();
    expect(atoms[0]).toEqual(target);
    expect(atoms.slice(1).map((a) => a.color)).toEqual([color, color, color]);
    expect(bonds.map((b) => b.color)).toEqual([color, color, color]);
  });

  for (const [reason, collection, index, patch] of [
    ["invalid last atom", "atoms", 2, { charge: 0.5 }],
    ["invalid merged root", "atoms", 1, { hydrogens: -1 }],
    ["out-of-range endpoint", "bonds", 1, { j: 3 }],
    ["self-bond", "bonds", 1, { j: 2 }],
    ["duplicate bond", "bonds", 1, { i: 0 }],
    ["invalid stereo", "bonds", 1, { order: 2 }],
    ["invalid overridden color", "bonds", 1, { color: "red" }],
  ] as const) {
    it(`leaves drawing and history unchanged for ${reason}`, () => {
      const graph = new MoleculeGraph();
      graph.addAtomInternal({ element: "C", x: 1, y: 2 });
      const history = new CommandManager({ events: { emit: () => {} } });
      history.execute(new AddAtomCommand(graph, { element: "F", x: 2, y: 2 }));
      history.undo();
      const before = graph.getMoleculeData();
      const template = structuredClone(amidinium);
      template.attachMode = "merge";
      Object.assign(template.data[collection][index], patch);
      const command = new PlaceFragmentCommand(graph, template, {
        x: 0,
        y: 0,
        targetAtom: 0,
        color: "#009988",
      });
      expect(() => history.execute(command)).toThrow();
      expect(graph.getMoleculeData()).toEqual(before);
      expect(history.canUndo()).toBe(false);
      expect(history.redo()).toBe(true);
      expect(graph.getAtom(1).element).toBe("F");
    });
  }
});
