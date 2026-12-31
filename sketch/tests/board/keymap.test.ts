import { isMac } from "@molcrafts/molvis-core/platform";
import { describe, expect, it } from "@rstest/core";
import { resolveKeymap } from "../../src/board/keymap";
import { SketchBoard } from "../../src/board/sketch_board";

/** The platform's primary modifier, and the one that must be ignored. */
const mod = isMac ? { metaKey: true } : { ctrlKey: true };
const wrongMod = isMac ? { ctrlKey: true } : { metaKey: true };

describe("resolveKeymap", () => {
  it("maps undo redo delete escape bond order elements", () => {
    expect(resolveKeymap({ key: "z", ...mod })).toEqual({ type: "undo" });
    expect(resolveKeymap({ key: "z", ...mod, shiftKey: true })).toEqual({
      type: "redo",
    });
    expect(resolveKeymap({ key: "y", ...mod })).toEqual({ type: "redo" });
    expect(resolveKeymap({ key: "Delete" })).toEqual({ type: "delete" });
    expect(resolveKeymap({ key: "Escape" })).toEqual({ type: "cancel" });
    expect(resolveKeymap({ key: "1" })).toEqual({
      type: "bondOrder",
      order: 1,
    });
    expect(resolveKeymap({ key: "c" })).toEqual({
      type: "element",
      symbol: "C",
    });
    expect(resolveKeymap({ key: "b" })).toEqual({
      type: "element",
      symbol: "B",
    });
    expect(resolveKeymap({ key: "t" })).toBeNull();
  });

  it("ignores the other platform's modifier", () => {
    // Regression: this file used to assert that *both* Meta and Ctrl
    // trigger undo/redo, which is what the board's own
    // `metaKey || ctrlKey` check did. On macOS that makes Ctrl+Z a
    // shortcut even though Ctrl there is the secondary-click modifier.
    expect(resolveKeymap({ key: "z", ...wrongMod })).toBeNull();
    expect(resolveKeymap({ key: "y", ...wrongMod })).toBeNull();
  });
});

function keyDown(
  board: SketchBoard,
  key: string,
  modifiers: KeyboardEventInit = {},
) {
  const event = Object.assign(new Event("keydown", { cancelable: true }), {
    key,
    ...modifiers,
  });
  board["onKeyDown"](event as KeyboardEvent);
  return event.defaultPrevented;
}

describe("Sketch canvas shortcuts", () => {
  it("leaves modified drawing keys and clipboard shortcuts unhandled", () => {
    for (const modifiers of [mod, wrongMod, { altKey: true }]) {
      const board = new SketchBoard();
      board.setTool("select");
      const before = board.getState();
      for (const key of "bcnohpsfixvd123") {
        expect(resolveKeymap({ key, ...modifiers })).toBeNull();
        expect(keyDown(board, key, modifiers)).toBe(false);
        expect(board.getState()).toEqual(before);
      }
      keyDown(board, "s");
      expect(keyDown(board, "i", modifiers)).toBe(false);
      expect(board.getState().element).toBe("S");
    }
  });

  it("keeps plain element sequences and bond orders", () => {
    const board = new SketchBoard();
    for (const symbol of ["Cl", "Br", "Si"]) {
      for (const key of symbol) expect(keyDown(board, key)).toBe(true);
      expect(board.getState()).toMatchObject({ tool: "atom", element: symbol });
    }
    expect(keyDown(board, "3")).toBe(true);
    expect(board.getState().bondOrder).toBe(3);
  });

  it("reports the entire drawing and lets Delete remove it in one undo step", () => {
    const board = new SketchBoard({ bondChainStep: 1 });
    board.setTool("select");
    board.drawChain(0, 0, 2, 0);
    board.drawAnnotation({
      kind: "text",
      x: 0,
      y: 2,
      label: { text: "Propane", size: 0.6 },
    });
    const drawing = board.getSketchDocument();
    board.replaceSelectedAtoms([1]);
    let state = board.getState();
    board.subscribe((next) => {
      state = next;
    });
    expect(keyDown(board, "A", mod)).toBe(true);
    expect(state).toMatchObject({
      selectedAtomCount: 3,
      selectedBondCount: 2,
      selectedAnnotationCount: 1,
    });
    keyDown(board, "Delete");
    expect(board.hasContent()).toBe(false);
    keyDown(board, "z", mod);
    expect(board.getSketchDocument()).toEqual(drawing);
    keyDown(board, "y", mod);
    expect(board.hasContent()).toBe(false);
  });

  it("ignores Select all on empty, read-only and disabled boards", () => {
    const board = new SketchBoard();
    expect(keyDown(board, "a", mod)).toBe(false);
    board.drawAtom({ element: "O", x: 0, y: 0 });
    board.setReadonly(true);
    expect(keyDown(board, "a", mod)).toBe(false);
    expect(board.selectedAtomIndices()).toEqual([]);
    board.setReadonly(false);
    board.setDisabled(true);
    expect(keyDown(board, "a", mod)).toBe(false);
    expect(board.selectedAtomIndices()).toEqual([]);
  });
});
