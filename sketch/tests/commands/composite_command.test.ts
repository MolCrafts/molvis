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
import { SetAtomElementCommand } from "../../src/commands/ops_commands";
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
