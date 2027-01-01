import { isMac } from "@molcrafts/molvis-core/platform";
import { expect, it, rstest } from "@rstest/core";
import { SketchBoard } from "../../src/board/sketch_board";
import { SketchComposer } from "../../src/ui/sketch_composer";

rstest.mock("@molcrafts/molvis-core/element-picker", () => ({}));

// Run the two canvas listeners in registration order, without mounting a DOM.
function shortcut(board: SketchBoard, key: string, shiftKey = false) {
  const target = new EventTarget();
  const composer = { board } as SketchComposer;
  target.addEventListener("keydown", (event) =>
    SketchComposer.prototype["handleFigureShortcut"].call(
      composer,
      event as KeyboardEvent,
    ),
  );
  target.addEventListener("keydown", (event) =>
    board["handleKeyDown"](event as KeyboardEvent),
  );
  const event = Object.assign(new Event("keydown", { cancelable: true }), {
    key,
    ctrlKey: !isMac,
    metaKey: isMac,
    shiftKey,
  });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

it("copies, pastes, duplicates and cuts a pyridine ring with the composer shortcuts", () => {
  const board = new SketchBoard();
  board.setTool("select");
  board.setFragmentTemplate("pyridine");
  board.placeFragmentAt(0, 0);
  const original = board.getMoleculeData();
  board.replaceSelectedAtoms([0, 1, 2, 3, 4, 5]);
  expect(shortcut(board, "c")).toBe(true);
  expect(board.getTool()).toBe("select");
  expect(shortcut(board, "v")).toBe(true);
  expect(board.selectedAtomIndices()).toEqual([6, 7, 8, 9, 10, 11]);
  expect(board.getMoleculeData().bonds.slice(6)).toEqual(
    original.bonds.map((bond) => ({ ...bond, i: bond.i + 6, j: bond.j + 6 })),
  );
  const pair = board.getMoleculeData();
  expect(shortcut(board, "d")).toBe(true);
  expect(board.selectedAtomIndices()).toEqual([12, 13, 14, 15, 16, 17]);
  const triple = board.getMoleculeData();
  expect(shortcut(board, "x")).toBe(true);
  expect(board.getMoleculeData()).toEqual(pair);
  board.undo();
  expect(board.getMoleculeData()).toEqual(triple);
});

it("leaves browser shortcuts alone when the board has no action", () => {
  const board = new SketchBoard();
  board.setTool("select");
  for (const key of ["c", "x", "v", "d"]) {
    expect(shortcut(board, key)).toBe(false);
  }
  expect(board.getTool()).toBe("select");
  board.drawAtom({ element: "C", x: 0, y: 0 });
  board.replaceSelectedAtoms([0]);
  expect(shortcut(board, "D", true)).toBe(false);
  board.setReadonly(true);
  expect(shortcut(board, "x")).toBe(false);
  board.setReadonly(false);
  board.setDisabled(true);
  expect(shortcut(board, "d")).toBe(false);
  expect(board.graph.atomCount()).toBe(1);
});
