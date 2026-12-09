import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { beforeEach, describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import { SceneIndex } from "../../src/scene_index";
import { SelectionManager } from "../../src/selection_manager";

function selected(manager: SelectionManager): number[] {
  return [...manager.getState().atoms].sort((a, b) => a - b);
}

describe("live expression selection over an edit-pool scene", () => {
  let sceneIndex: SceneIndex;
  let selectionManager: SelectionManager;

  beforeEach(() => {
    sceneIndex = new SceneIndex();
    selectionManager = new SelectionManager(sceneIndex);
    const atoms = sceneIndex.metaRegistry.atoms;
    atoms.setEdit(0, {
      type: "atom",
      atomId: 0,
      element: "C",
      position: { x: 0, y: 0, z: 0 },
    });
    atoms.setEdit(1, {
      type: "atom",
      atomId: 1,
      element: "O",
      position: { x: 10, y: 0, z: 0 },
    });
    atoms.setEdit(2, {
      type: "atom",
      atomId: 2,
      element: "H",
      position: { x: 5, y: 5, z: 0 },
    });
  });

  test("selects by element", () => {
    selectionManager.selectByExpression("element C");
    expect(selected(selectionManager)).toEqual([0]);
  });

  test("selects by coordinate and logic", () => {
    selectionManager.selectByExpression("x > 2");
    expect(selected(selectionManager)).toEqual([1, 2]);
    selectionManager.selectByExpression("x > 2 and y < 2");
    expect(selected(selectionManager)).toEqual([1]);
  });

  test("selects by neighbourhood", () => {
    selectionManager.selectByExpression("within 7.1 of element H");
    expect(selected(selectionManager)).toEqual([0, 1, 2]);
    selectionManager.selectByExpression("within 7 of element H");
    expect(selected(selectionManager)).toEqual([2]);
  });

  test("adds to the selection", () => {
    selectionManager.selectByExpression("element C");
    selectionManager.selectByExpression("element O", "add");
    expect(selected(selectionManager)).toEqual([0, 1]);
  });

  test("a failing expression throws and keeps the previous selection", () => {
    selectionManager.selectByExpression("element C");
    let thrown: unknown;
    try {
      selectionManager.selectByExpression("foo == 1");
    } catch (error) {
      thrown = error;
    }
    // molrs' SelectError, naming the expression and the offending range.
    const error = thrown as Error & {
      expression: string;
      start: number;
      end: number;
    };
    expect(error.name).toBe("SelectError");
    expect(error.expression).toBe("foo == 1");
    expect(error.message.startsWith('Expression "foo == 1": ')).toBe(true);
    expect([error.start, error.end]).toEqual([0, 3]);
    expect(selected(selectionManager)).toEqual([0]);
  });
});

function drawnFrame(): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", Float64Array.of(0, 1.5, 6, 30));
  atoms.set("y", new Float64Array(4));
  atoms.set("z", new Float64Array(4));
  atoms.set("element", ["C", "C", "C", "O"]);
  atoms.set("res_name", ["ALA", "ALA", "LIG", "HOH"]);
  frame.set("atoms", atoms);
  return frame;
}

describe("live expression selection over the drawn frame", () => {
  test("reads the frame's own columns", () => {
    const sceneIndex = new SceneIndex();
    sceneIndex.metaRegistry.atoms.setFrame(drawnFrame());
    const manager = new SelectionManager(sceneIndex);
    manager.selectByExpression("within 5 of (res_name LIG)");
    expect(selected(manager)).toEqual([1, 2]);
  });

  test("maps rows back to scene ids once an atom is deleted", () => {
    const sceneIndex = new SceneIndex();
    sceneIndex.metaRegistry.atoms.setFrame(drawnFrame());
    sceneIndex.metaRegistry.atoms.removeEdit(0);
    const manager = new SelectionManager(sceneIndex);
    manager.selectByExpression("element C");
    expect(selected(manager)).toEqual([1, 2]);
    manager.selectByExpression("res_name HOH");
    expect(selected(manager)).toEqual([3]);
  });
});
