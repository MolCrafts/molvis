import { describe, expect, it } from "@rstest/core";
import { SketchBoard } from "../../src/board/sketch_board";
import { distance } from "../../src/geometry/plane";

function drawing() {
  const board = new SketchBoard();
  board.loadSketchDocument({
    atoms: [
      { element: "C", x: 2, y: 1 },
      { element: "F", x: 4, y: 1, color: "#008866" },
      { element: "Cl", x: 0, y: 4 },
      { element: "Br", x: 1, y: -1 },
      { element: "H", x: 3, y: -1 },
    ],
    bonds: [
      { i: 0, j: 1, order: 1, stereo: "up", color: "#008866" },
      { i: 0, j: 2, order: 1, stereo: "down" },
      { i: 0, j: 3, order: 1, stereo: "none" },
      { i: 0, j: 4, order: 1 },
    ],
    annotations: [{ kind: "ellipse", x: 10, y: 5, width: 2, height: 1 }],
  });
  return board;
}

describe("SketchBoard selection transforms", () => {
  it("rotates the union of atoms and bond ends once about their centroid", () => {
    const board = drawing();
    const before = board.getSketchDocument();
    board.replaceSelectedAtoms([0, 2]);
    // The canvas adds bonds independently of atoms on Shift+click.
    board["selectedBonds"].add(0);
    board.rotateSelection(90);
    const turned = board.getSketchDocument();
    // Centroid (2, 2) differs from the bounding box centre.
    for (const [i, [x, y]] of [
      [1, 2],
      [1, 0],
      [4, 4],
    ].entries()) {
      expect(turned.atoms[i].x).toBeCloseTo(x, 12);
      expect(turned.atoms[i].y).toBeCloseTo(y, 12);
    }
    expect(turned.atoms.slice(3)).toEqual(before.atoms.slice(3));
    expect(turned.bonds).toEqual(before.bonds);
    expect(turned.annotations).toEqual(before.annotations);

    board.rotateSelection(-37.5);
    const rotated = board.getSketchDocument();
    for (let i = 0; i < 3; i++) {
      for (let j = i + 1; j < 3; j++) {
        expect(distance(rotated.atoms[i], rotated.atoms[j])).toBeCloseTo(
          distance(before.atoms[i], before.atoms[j]),
          12,
        );
      }
    }
    expect(rotated).not.toEqual(turned);
    board.undo();
    expect(board.getSketchDocument()).toEqual(turned);
    board.undo();
    expect(board.getSketchDocument()).toEqual(before);
    expect(board.history.canUndo()).toBe(false);
    board.redo();
    board.redo();
    expect(board.getSketchDocument()).toEqual(rotated);
  });

  it("mirrors internal wedges, including bonds selected by their atoms alone", () => {
    const board = drawing();
    const before = board.getSketchDocument();
    board.replaceSelectedAtoms([0, 1, 2, 3, 4]);
    board.flipSelection("horizontal");
    const flipped = board.getSketchDocument();
    expect(flipped.atoms).toEqual(
      before.atoms.map((atom) => ({ ...atom, x: 4 - atom.x })),
    );
    expect(flipped.bonds).toEqual([
      { ...before.bonds[0], stereo: "down" },
      { ...before.bonds[1], stereo: "up" },
      ...before.bonds.slice(2),
    ]);
    expect(flipped.annotations).toEqual(before.annotations);
    board.undo();
    expect(board.getSketchDocument()).toEqual(before);
    expect(board.history.canUndo()).toBe(false);
    board.redo();
    expect(board.getSketchDocument()).toEqual(flipped);
  });

  it("flips a selected bond vertically without changing a boundary wedge", () => {
    const board = drawing();
    const before = board.getSketchDocument();
    board["selectedBonds"].add(1);
    board.flipSelection("vertical");
    expect(board.getMoleculeData()).toEqual({
      atoms: [
        { ...before.atoms[0], y: 4 },
        before.atoms[1],
        { ...before.atoms[2], y: 1 },
        ...before.atoms.slice(3),
      ],
      bonds: [
        before.bonds[0],
        { ...before.bonds[1], stereo: "up" },
        ...before.bonds.slice(2),
      ],
    });
    board.undo();
    expect(board.getSketchDocument()).toEqual(before);
  });

  it("keeps redo intact for invalid angles, empty selections and blocked edits", () => {
    const board = drawing();
    const before = board.getSketchDocument();
    board.replaceSelectedAtoms([0, 1, 2]);
    board.rotateSelection(25);
    board.undo();
    board.rotateSelection(90);
    board.flipSelection("horizontal");
    board.replaceSelectedAtoms([0]);
    board.flipSelection("vertical");
    board.rotateSelection(45);
    board.replaceSelectedAtoms([0, 1, 2]);
    board.rotateSelection(0);
    board.rotateSelection(360);
    for (const angle of [NaN, Infinity, -Infinity]) {
      expect(() => board.rotateSelection(angle)).toThrow(/finite/);
    }
    board.setDisabled(true);
    board.rotateSelection(90);
    board.flipSelection("horizontal");
    board.setDisabled(false);
    board.setReadonly(true);
    board.rotateSelection(90);
    board.flipSelection("vertical");
    expect(board.getSketchDocument()).toEqual(before);
    expect(board.getState()).toMatchObject({ canUndo: false, canRedo: true });
  });
});
