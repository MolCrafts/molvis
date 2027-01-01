import { describe, expect, it } from "@rstest/core";
import { SketchBoard } from "../../src/board/sketch_board";
import { DEFAULT_BOND_LENGTH } from "../../src/geometry/snap";

function drawing(disabled = false, zoomRange: [number, number] = [15, 60]) {
  const board = new SketchBoard({ zoomRange });
  board.resize(400, 300);
  // 30 px per Å keeps the finger positions below in whole units.
  board.viewport.setScale(30);
  board.loadMoleculeData({
    atoms: [
      { element: "C", x: 0, y: 0 },
      { element: "O", x: 1, y: 0 },
    ],
    bonds: [{ i: 0, j: 1, order: 2 }],
  });

  if (disabled) board.setDisabled(true);
  const captured = new Set<number>();
  const left = 41;
  const top = 23;
  board.markDirty = () => {};
  board["canvas"] = {
    style: {},
    focus() {},
    getContext: () => null,
    getBoundingClientRect: () => ({ left, top }),
    setPointerCapture: (id: number) => captured.add(id),
    hasPointerCapture: (id: number) => captured.has(id),
    releasePointerCapture: (id: number) => captured.delete(id),
  } as unknown as HTMLCanvasElement;
  function touch(
    action: "Down" | "Move" | "Up" | "Cancel",
    pointerId: number,
    x: number,
    y: number,
    pointerType = "touch",
  ) {
    board[`onPointer${action}`]({
      pointerId,
      pointerType,
      button: 0,
      clientX: x + left,
      clientY: y + top,
      preventDefault() {},
    } as PointerEvent);
  }
  return { board, touch, captured, view: board.viewport };
}

describe("SketchBoard touch navigation", () => {
  it.each([
    [15, 60, 1, 24],
    [15, 60, 2, 36],
    [40, 80, 1, 30],
    [40, 80, 2, 36],
    [10, 20, 1, 24],
    [10, 20, 2, 30],
  ] as const)(
    "pans a fitted view without changing scale (range %i–%i, finger %i moves first)",
    (min, max, first, intermediate) => {
      // The cases are in px per default bond; the board's scale is px per Å.
      const px = 1 / DEFAULT_BOND_LENGTH;
      const { board, touch, view } = drawing(false, [min * px, max * px]);
      board.fitToView();
      expect(view.getScale()).toBeCloseTo(30 * px);
      const anchor = view.screenToDoc(150, 100);
      touch("Down", 1, 100, 100);
      touch("Down", 2, 200, 100);
      // The span changes temporarily. A fitted view outside the host range
      // can zoom toward the range while the second finger catches up.
      touch("Move", first, first === 1 ? 120 : 220, 100);
      expect(view.getScale()).toBeCloseTo(intermediate * px);
      touch("Move", first === 1 ? 2 : 1, first === 1 ? 220 : 120, 100);
      touch("Up", 1, 120, 100);
      touch("Up", 2, 220, 100);
      expect(view.getScale()).toBeCloseTo(30 * px);
      expect(view.docToScreen(anchor.x, anchor.y).x).toBeCloseTo(170);
      expect(view.docToScreen(anchor.x, anchor.y).y).toBeCloseTo(100);
    },
  );

  it("keeps the drawing under the moving midpoint and respects zoom limits", () => {
    const { board, touch, captured, view } = drawing();
    const anchor = view.screenToDoc(120, 90);
    touch("Down", 3, 80, 90);
    touch("Down", 7, 160, 90);
    expect([...captured]).toEqual([3, 7]);
    touch("Move", 3, 60, 90);
    touch("Move", 7, 180, 90);
    expect(view.getScale()).toBeCloseTo(45);
    expect(view.screenToDoc(120, 90).x).toBeCloseTo(anchor.x);
    expect(view.screenToDoc(120, 90).y).toBeCloseTo(anchor.y);

    touch("Move", 7, 260, 120);
    expect(view.getScale()).toBe(60);
    touch("Move", 3, 140, 120);
    expect(view.getScale()).toBeCloseTo(45);
    expect(view.screenToDoc(200, 120).x).toBeCloseTo(anchor.x);
    expect(view.screenToDoc(200, 120).y).toBeCloseTo(anchor.y);
    touch("Move", 7, 160, 120);
    expect(view.getScale()).toBe(15);
    touch("Up", 3, 140, 120);
    touch("Up", 7, 160, 120);
    expect(captured.size).toBe(0);
    expect(board.getState().canUndo).toBe(false);
  });

  it.each([
    ["bond", 200, 150],
    ["select", 200, 150],
    ["select", 120, 80],
    ["erase", 200, 150],
  ] as const)("interrupts %s at (%i, %i) without committing", (tool, x, y) => {
    const { board, touch, view } = drawing();
    board.setTool(tool);
    board.replaceSelectedAtoms([1]);
    const before = board.getSketchDocument();
    touch("Down", 1, x, y);
    touch("Move", 1, 260, 200);
    touch("Down", 2, 320, 200);
    touch("Move", 2, 350, 200);
    expect(view.getScale()).toBeCloseTo(45);
    touch("Up", 2, 350, 200);
    const pan = view.getPan();
    touch("Move", 1, 300, 220);
    touch("Up", 1, 300, 220);
    expect(view.getPan()).toEqual(pan);
    expect(board.getSketchDocument()).toEqual(before);
    expect(board.getState().canUndo).toBe(false);
    expect(board.selectedAtomIndices()).toEqual([1]);
  });

  it.each(["first atom", "last atom", "mixed selection"])(
    "keeps the selection cleared after deleting the %s before the second touch",
    (target) => {
      const { board, touch } = drawing();
      board.setTool("select");
      const x = target === "last atom" ? 230 : 200;
      if (target === "mixed selection") {
        board.loadSketchDocument({
          ...board.getMoleculeData(),
          annotations: [
            { kind: "rectangle", x: -2, y: 0, width: 1, height: 1 },
          ],
        });
        touch("Down", 3, 80, 80);
        touch("Up", 3, 280, 220);
        expect(board.getState()).toMatchObject({
          selectedAtomCount: 2,
          selectedBondCount: 1,
          selectedAnnotationCount: 1,
        });
      } else {
        board.replaceSelectedAtoms([target === "first atom" ? 0 : 1]);
      }
      const before = board.getSketchDocument();
      touch("Down", 1, x, 150);
      board.deleteSelection();
      const deleted = board.getState();
      expect(deleted.atomCount).toBe(target === "mixed selection" ? 0 : 1);
      touch("Down", 2, 300, 150);
      touch("Up", 2, 300, 150);
      touch("Up", 1, x, 150);

      // A saved index can now point to another atom or no longer exist.
      expect(board.getState()).toEqual(deleted);
      board.undo();
      expect(board.getSketchDocument()).toEqual(before);
      expect(board.getState().canUndo).toBe(false);
    },
  );

  it.each([
    ["touch", "color"],
    ["touch", "label"],
    ["mouse", "color"],
    ["mouse", "label"],
  ] as const)("finishes a %s drag across a host %s edit", (pointer, edit) => {
    const { board, touch } = drawing();
    board.setTool("select");
    const before = board.getSketchDocument();
    touch("Down", 1, 200, 150, pointer);
    touch("Move", 1, 170, 150, pointer);
    if (edit === "color") board.applyColorToSelection("#117733");
    else board.updateAtomLabel(1, "OH");
    const styled = board.getSketchDocument();
    expect(styled).not.toEqual(before);
    touch("Up", 1, 140, 150, pointer);

    expect(board.getMoleculeData().atoms[0].x).toBeCloseTo(-2);
    board.undo();
    expect(board.getSketchDocument()).toEqual(styled);
    board.undo();
    expect(board.getSketchDocument()).toEqual(before);
  });

  it.each([
    ["duplicate", 2],
    ["place", 2],
    ["send to back", 0],
    ["remove", undefined],
  ] as const)(
    "preserves figure selection after %s during a touch",
    (action, index) => {
      const { board, touch, view } = drawing();
      const shape = {
        kind: "rectangle" as const,
        x: -2,
        y: 0,
        width: 2,
        height: 2,
      };
      board.drawAnnotation({ ...shape, x: 3 });
      board.placeAnnotation(shape);
      const before = board.getSketchDocument();
      touch("Down", 1, 110, 150);
      expect(board.getSelectedAnnotation()?.index).toBe(1);

      if (action === "duplicate") board.duplicateSelectedAnnotations();
      else if (action === "place") board.placeAnnotation({ ...shape, y: 3 });
      else if (action === "send to back") board.sendSelectedAnnotationsToBack();
      else board.removeAnnotation(1);
      expect(board.getSelectedAnnotation()?.index).toBe(index);

      const scale = view.getScale();
      touch("Down", 2, 240, 150);
      touch("Move", 2, 270, 150);
      expect(view.getScale()).toBeGreaterThan(scale);
      touch("Up", 2, 270, 150);
      touch("Up", 1, 110, 150);
      expect(board.getSelectedAnnotation()?.index).toBe(index);
      board.undo();
      expect(board.getSketchDocument()).toEqual(before);
    },
  );

  it("recovers from coincident touches in read-only preview", () => {
    const { board, touch, view } = drawing();
    board.setReadonly(true);
    touch("Down", 1, 100, 100);
    touch("Down", 2, 100, 100);
    touch("Move", 1, 100, 100);
    touch("Move", 2, 150, 100);
    touch("Move", 2, 200, 100);
    expect(view.getScale()).toBe(60);
    expect(view.docToScreen(0, 0).x).toBeCloseTo(350);
    expect(view.docToScreen(0, 0).y).toBeCloseTo(200);
    touch("Move", 2, 100, 100);
    expect(Number.isFinite(view.getPan().x)).toBe(true);
    expect(Number.isFinite(view.getPan().y)).toBe(true);
  });

  it.each(["cancel", "blur"])("ends both captures on %s", (reason) => {
    const { board, touch, captured, view } = drawing();
    touch("Down", 1, 100, 100);
    touch("Down", 2, 150, 100);
    if (reason === "cancel") touch("Cancel", 2, 150, 100);
    else board["onWindowBlur"]();
    expect(captured.size).toBe(0);
    touch("Move", 1, 50, 100);
    touch("Up", 1, 50, 100);
    expect(view.getScale()).toBe(30);
    expect(view.getPan()).toEqual({ x: 0, y: 0 });
    expect(board.getState().canUndo).toBe(false);
    touch("Down", 3, 110, 150);
    touch("Up", 3, 110, 150);
    expect(board.getMoleculeData().atoms[2]).toMatchObject({ x: -3, y: 0 });
  });

  it("ignores a third pointer and can pinch again with the remaining finger", () => {
    const { touch, view } = drawing();
    touch("Down", 1, 100, 100);
    touch("Down", 2, 200, 100);
    touch("Down", 3, 300, 100);
    touch("Move", 3, 360, 100);
    touch("Cancel", 3, 360, 100);
    expect(view.getScale()).toBe(30);
    touch("Move", 1, 50, 100);
    expect(view.getScale()).toBe(45);
    touch("Up", 1, 50, 100);
    touch("Move", 2, 250, 100);
    touch("Down", 4, 100, 100);
    touch("Move", 2, 200, 100);
    expect(view.getScale()).toBeCloseTo(30);
  });

  it("ignores touches while disabled", () => {
    const { board, touch, captured, view } = drawing(true);
    touch("Down", 1, 100, 100);
    touch("Down", 2, 200, 100);
    touch("Move", 2, 300, 100);
    expect(captured.size).toBe(0);
    expect(view.getScale()).toBe(30);
    expect(view.getPan()).toEqual({ x: 0, y: 0 });
    expect(board.getState().canUndo).toBe(false);
  });

  it("still draws a bond with one finger and ignores a second input type", () => {
    const { board, touch, view } = drawing();
    board.setTool("bond");
    touch("Down", 1, 200, 150);
    touch("Down", 2, 300, 150, "pen");
    touch("Move", 1, 170, 150);
    touch("Up", 1, 170, 150);
    expect(view.getScale()).toBe(30);
    expect(board.getMoleculeData().bonds).toHaveLength(2);
    board.undo();
    expect(board.getState().canUndo).toBe(false);
  });
});
