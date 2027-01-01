import { CommandManager } from "@molcrafts/molvis-core/command";
import { describe, expect, it, rstest } from "@rstest/core";
import type { SketchAnnotation } from "../../src/annotations";
import { ReplaceAnnotationsCommand } from "../../src/commands/annotation_commands";
import { SetAtomColorCommand } from "../../src/commands/appearance_commands";
import { CompositeCommand } from "../../src/commands/composite_command";
import {
  AddAtomCommand,
  AddBondCommand,
} from "../../src/commands/edit_commands";
import {
  AdjustAtomChargeCommand,
  MoveSelectionCommand,
  SetAtomElementCommand,
} from "../../src/commands/ops_commands";
import { PlaceBondFromPointCommand } from "../../src/commands/place_bond_from_point_command";
import { PlaceTerminalBondCommand } from "../../src/commands/place_terminal_bond_command";
import { MoleculeGraph } from "../../src/molecule_graph";

describe("CompositeCommand", () => {
  it("rolls back completed edits on rejection and keeps existing redo history", () => {
    const graph = new MoleculeGraph();
    const history = new CommandManager({ events: { emit: () => {} } });
    graph.loadMoleculeData({
      atoms: [{ element: "C", x: 0, y: 0, label: "Me" }],
      bonds: [],
    });
    const before = graph.getMoleculeData();
    history.execute(new SetAtomElementCommand(graph, 0, "N"));
    history.undo();

    const edit = new CompositeCommand([
      new AddAtomCommand(graph, { element: "O", x: 1, y: 0 }),
      new AddBondCommand(graph, { i: 0, j: 1, order: 1 }),
      new AddBondCommand(graph, { i: 1, j: 0, order: 2 }),
    ]);
    expect(() => history.execute(edit)).toThrow(/duplicate bond/);
    expect(graph.getMoleculeData()).toStrictEqual(before);
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(true);
    expect(history.redo()).toBe(true);
    expect(graph.getAtom(0).element).toBe("N");
  });

  it("restores exact coordinates and optional charges after a later rejection", () => {
    const graph = new MoleculeGraph();
    const history = new CommandManager({ events: { emit: () => {} } });
    graph.loadMoleculeData({
      atoms: [
        { element: "N", x: 0.1, y: 0 },
        { element: "O", x: 1, y: 0, charge: 0 },
      ],
      bonds: [{ i: 0, j: 1, order: 1 }],
    });
    const before = graph.getMoleculeData();
    const edit = new CompositeCommand([
      new AdjustAtomChargeCommand(graph, 0, 1),
      new AdjustAtomChargeCommand(graph, 1, -1),
      new MoveSelectionCommand(graph, [0, 1], 0.2, 0),
      new AddBondCommand(graph, { i: 1, j: 0, order: 2 }),
    ]);
    expect(() => history.execute(edit)).toThrow(/duplicate bond/);
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(false);
    expect(graph.getMoleculeData()).toStrictEqual(before);
  });

  for (const [name, makeChild] of [
    [
      "selection move",
      (g: MoleculeGraph, i: number) =>
        new MoveSelectionCommand(g, [0, i], 1, 0),
    ],
    [
      "bond from point",
      (g: MoleculeGraph, i: number) =>
        new PlaceBondFromPointCommand(g, 2, 0, 1, 0, 1, "C", 1, undefined, {
          x: 1,
          y: 0,
          existingIndex: i,
        }),
    ],
    [
      "terminal bond",
      (g: MoleculeGraph, i: number) =>
        new PlaceTerminalBondCommand(g, i, 2, 0, 1, 1, undefined, {
          x: 2,
          y: 0,
          existingIndex: null,
        }),
    ],
  ] as const) {
    it(`leaves no partial ${name} when a child encounters a stale atom index`, () => {
      const graph = new MoleculeGraph();
      const history = new CommandManager({ events: { emit: () => {} } });
      graph.loadMoleculeData({
        atoms: [
          { element: "C", x: 0, y: 0 },
          { element: "N", x: 1, y: 0 },
        ],
        bonds: [],
      });
      const before = graph.getMoleculeData();
      const edit = (index: number) =>
        new CompositeCommand([
          new SetAtomElementCommand(graph, 0, "O"),
          makeChild(graph, index),
        ]);
      history.execute(edit(1));
      const after = graph.getMoleculeData();
      expect(history.undo()).toBe(true);
      expect(graph.getMoleculeData()).toStrictEqual(before);
      expect(() => history.execute(edit(3))).toThrow(/out of range/);
      expect(history.canUndo()).toBe(false);
      expect(history.canRedo()).toBe(true);
      expect(graph.getMoleculeData()).toStrictEqual(before);
      expect(history.redo()).toBe(true);
      expect(graph.getMoleculeData()).toStrictEqual(after);
    });
  }

  for (const outcome of ["undo", "rejection"]) {
    it(`restores both steps of a repeated selection move on ${outcome}`, () => {
      const graph = new MoleculeGraph();
      const history = new CommandManager({ events: { emit: () => {} } });
      graph.loadMoleculeData({
        atoms: [{ element: "C", x: 0, y: 0 }],
        bonds: [],
      });
      const before = graph.getMoleculeData();
      const step = new MoveSelectionCommand(graph, [0], 1, 0);
      if (outcome === "undo") {
        history.execute(new CompositeCommand([step, step]));
        expect(graph.getAtom(0).x).toBe(2);
        expect(history.undo()).toBe(true);
      } else {
        const invalid = new AddBondCommand(graph, { i: 0, j: 1, order: 1 });
        const edit = new CompositeCommand([step, step, invalid]);
        expect(() => history.execute(edit)).toThrow(/out of range/);
      }
      expect(history.canUndo()).toBe(false);
      expect(history.canRedo()).toBe(outcome === "undo");
      expect(graph.getMoleculeData()).toStrictEqual(before);
      if (outcome === "undo") {
        expect(history.redo()).toBe(true);
        expect(graph.getAtom(0).x).toBe(2);
      }
    });
  }

  it("keeps each snapshot when charge and placement commands repeat", () => {
    const graph = new MoleculeGraph();
    const history = new CommandManager({ events: { emit: () => {} } });
    graph.loadMoleculeData({
      atoms: [{ element: "N", x: 0, y: 0 }],
      bonds: [],
    });
    const before = graph.getMoleculeData();
    const charge = new AdjustAtomChargeCommand(graph, 0, 1);
    const bond = new PlaceTerminalBondCommand(graph, 0, 1, 0, 1);
    history.execute(new CompositeCommand([charge, charge, bond, bond]));
    expect(graph.getAtom(0).charge).toBe(2);
    expect(graph.bondCount()).toBe(1);
    expect(history.undo()).toBe(true);
    expect(graph.getMoleculeData()).toStrictEqual(before);
  });

  it("removes a new bond start if its second endpoint is invalid", () => {
    const graph = new MoleculeGraph();
    const history = new CommandManager({ events: { emit: () => {} } });
    const before = graph.getMoleculeData();
    const edit = new CompositeCommand([
      new AddAtomCommand(graph, { element: "O", x: 0, y: 0 }),
      new PlaceBondFromPointCommand(graph, 2, 0, Number.NaN, 0, 1),
    ]);
    expect(() => history.execute(edit)).toThrow(/coordinates must be finite/);
    expect(graph.getMoleculeData()).toStrictEqual(before);
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(false);
  });

  it("keeps structure and artwork together through failed undo, redo and retry", () => {
    const graph = new MoleculeGraph();
    const history = new CommandManager({ events: { emit: () => {} } });
    graph.loadMoleculeData({
      atoms: [{ element: "C", x: 0, y: 0 }],
      bonds: [],
    });
    let annotations: readonly SketchAnnotation[] = [];
    const drawing = () => ({ ...graph.getMoleculeData(), annotations });
    const before = drawing();
    const element = new SetAtomElementCommand(graph, 0, "N");
    const color = new SetAtomColorCommand(graph, 1, "#ff0000");
    const label: SketchAnnotation = {
      kind: "text",
      x: 2,
      y: 0,
      label: { text: "N–O", size: 1 },
    };
    const edit = new CompositeCommand([
      element,
      new AddAtomCommand(graph, { element: "O", x: 1, y: 0, charge: -1 }),
      new AddBondCommand(graph, { i: 0, j: 1, order: 1, stereo: "up" }),
      new ReplaceAnnotationsCommand(
        (items) => {
          annotations = items;
        },
        annotations,
        [label],
      ),
      color,
    ]);
    expect(history.execute(edit)).toBeUndefined();
    const after = drawing();
    expect(after.annotations).toEqual([label]);
    expect(after.atoms[1].color).toBe("#ff0000");

    const failure = new Error("cannot restore element");
    rstest.spyOn(element, "undo").mockImplementationOnce(() => {
      throw failure;
    });
    let thrown: unknown;
    try {
      history.undo();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(failure);
    expect(drawing()).toStrictEqual(after);
    expect(history.canUndo()).toBe(true);
    expect(history.canRedo()).toBe(false);
    expect(history.undo()).toBe(true);
    expect(drawing()).toStrictEqual(before);

    rstest.spyOn(color, "do").mockImplementationOnce(() => {
      throw new Error("cannot apply color");
    });
    expect(() => history.redo()).toThrow("cannot apply color");
    expect(drawing()).toStrictEqual(before);
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(true);
    expect(history.redo()).toBe(true);
    expect(drawing()).toStrictEqual(after);
    expect(history.canUndo()).toBe(true);
    expect(history.canRedo()).toBe(false);
  });

  it("reports the original and all recovery failures while continuing rollback", () => {
    const graph = new MoleculeGraph();
    const history = new CommandManager({ events: { emit: () => {} } });
    const original = new Error("rejected");
    const first = new Error("first rollback failed");
    const second = new Error("second rollback failed");
    const edit = new CompositeCommand([
      new AddAtomCommand(graph, { element: "C", x: 0, y: 0 }),
      {
        do() {},
        undo() {
          throw second;
        },
      },
      {
        do() {},
        undo() {
          throw first;
        },
      },
      {
        do() {
          throw original;
        },
        undo() {
          throw new Error("never applied");
        },
      },
    ]);
    let thrown: unknown;
    try {
      history.execute(edit);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AggregateError);
    expect((thrown as AggregateError).cause).toBe(original);
    expect((thrown as AggregateError).errors).toEqual([
      original,
      first,
      second,
    ]);
    expect(graph.getMoleculeData()).toStrictEqual({ atoms: [], bonds: [] });
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(false);
  });
});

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
