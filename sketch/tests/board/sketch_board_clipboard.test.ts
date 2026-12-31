import { describe, expect, it } from "@rstest/core";
import type { SketchDocument } from "../../src/annotations";
import { SketchBoard } from "../../src/board/sketch_board";

const drawing: SketchDocument = {
  atoms: [
    {
      element: "N",
      x: 0,
      y: 0,
      charge: 1,
      label: "NH₃⁺",
      hydrogens: 3,
      color: "#1144aa",
    },
    { element: "C", x: 1, y: 1, hydrogens: 3 },
    { element: "C", x: 1, y: 0, hydrogens: 1, port: "$R" },
    { element: "C", x: 2, y: 0, hydrogens: 0 },
    { element: "O", x: 2, y: -1 },
    { element: "O", x: 3, y: 0, charge: -1 },
  ],
  bonds: [
    { i: 2, j: 0, order: 1, stereo: "down", color: "#887766" },
    { i: 2, j: 1, order: 1 },
    { i: 2, j: 3, order: 1 },
    { i: 3, j: 4, order: 2 },
    { i: 3, j: 5, order: 1 },
  ],
  annotations: [
    { kind: "text", x: 0, y: 2, label: { text: "Alanine", size: 0.6 } },
    {
      kind: "bracket",
      variant: "square",
      x: 1,
      y: 0,
      width: 4,
      height: 3,
      rotation: 15,
      cornerLabels: { bottomRight: { text: "n", size: 0.5, italic: true } },
    },
  ],
};

describe("SketchBoard clipboard", () => {
  it("pastes an independent snapshot with only internal bonds and translates artwork with the atoms", () => {
    const board = new SketchBoard();
    board.loadSketchDocument(drawing);
    const original = board.getSketchDocument();
    board.replaceSelectedAtoms([4, 3, 2, 0]);
    // A marquee can include both artwork and atoms.
    board["selectedAnnotations"].add(1);
    expect(board.copySelection()).toBe(true);
    expect(board.getState().canUndo).toBe(false);
    board.updateAtomLabel(0, "Edited");
    board.updateAnnotation(1, drawing.annotations[0]);
    const edited = board.getSketchDocument();
    expect(board.paste()).toBe(true);
    const pasted = board.getSketchDocument();
    expect(board.selectedAtomIndices()).toEqual([6, 7, 8, 9]);
    expect(board.getState()).toMatchObject({
      selectedBondCount: 3,
      selectedAnnotationCount: 1,
    });
    const { x: dx, y: dy } = pasted.atoms[6];
    expect(Math.hypot(dx, dy)).toBeGreaterThan(0);
    const translated = (item: { x: number; y: number }) => ({
      ...item,
      x: item.x + dx,
      y: item.y + dy,
    });
    expect(pasted.atoms).toEqual([
      ...edited.atoms,
      ...[0, 2, 3, 4].map((i) => translated(original.atoms[i])),
    ]);
    expect(pasted.bonds).toEqual([
      ...edited.bonds,
      { i: 7, j: 6, order: 1, stereo: "down", color: "#887766" },
      { i: 7, j: 8, order: 1 },
      { i: 8, j: 9, order: 2 },
    ]);
    expect(pasted.annotations).toEqual([
      ...edited.annotations,
      translated(original.annotations[1]),
    ]);
    expect(board.getSelectedAnnotation()?.index).toBe(2);
    board.paste();
    expect(board.selectedAtomIndices()).toEqual([10, 11, 12, 13]);
    expect(board.graph.getAtom(10)).not.toEqual(pasted.atoms[6]);
    expect(board.getMoleculeData().bonds.slice(pasted.bonds.length)).toEqual([
      { i: 11, j: 10, order: 1, stereo: "down", color: "#887766" },
      { i: 11, j: 12, order: 1 },
      { i: 12, j: 13, order: 2 },
    ]);
    board.undo();
    expect(board.getSketchDocument()).toEqual(pasted);
    board.undo();
    expect(board.getSketchDocument()).toEqual(edited);
    board.redo();
    expect(board.getSketchDocument()).toEqual(pasted);
  });

  it("cuts a mixed selection as one edit, including incident bonds, and restores the exact document", () => {
    const board = new SketchBoard();
    board.loadSketchDocument(drawing);
    const original = board.getSketchDocument();
    board.replaceSelectedAtoms([0, 2]);
    board["selectedAnnotations"].add(0);
    expect(board.cutSelection()).toBe(true);
    const cut = board.getSketchDocument();
    expect(cut.atoms).toHaveLength(4);
    expect(cut.bonds).toEqual([
      { i: 1, j: 2, order: 2 },
      { i: 1, j: 3, order: 1 },
    ]);
    expect(cut.annotations).toEqual([original.annotations[1]]);
    board.undo();
    expect(board.getSketchDocument()).toEqual(original);
    board.redo();
    expect(board.getSketchDocument()).toEqual(cut);
    board.paste();
    expect(board.graph.getBond(2)).toMatchObject({
      i: 5,
      j: 4,
      stereo: "down",
    });
    expect(board.getSelectedAnnotation()?.item).toMatchObject({
      label: { text: "Alanine" },
    });
  });

  it("duplicates a selected bond with both endpoints without replacing the artwork clipboard", () => {
    const board = new SketchBoard();
    board.loadSketchDocument(drawing);
    board.placeAnnotation(drawing.annotations[0]);
    board.copySelection();
    board.replaceSelectedAtoms([]);
    board["selectedBonds"].add(0);
    expect(board.duplicateSelection()).toBe(true);
    expect(board.selectedAtomIndices()).toEqual([6, 7]);
    expect(board.graph.getBond(5)).toMatchObject({
      i: 7,
      j: 6,
      stereo: "down",
    });
    board.undo();
    board.paste();
    expect(board.getMoleculeData()).toEqual({
      atoms: drawing.atoms,
      bonds: drawing.bonds,
    });
    expect(board.getSelectedAnnotation()?.index).toBe(3);
  });

  it("does nothing with empty input or while disabled or read-only", () => {
    const board = new SketchBoard();
    board.loadSketchDocument(drawing);
    const before = board.getSketchDocument();
    expect(board.paste()).toBe(false);
    expect(board.copySelection()).toBe(false);
    expect(board.cutSelection()).toBe(false);
    expect(board.duplicateSelection()).toBe(false);
    board.replaceSelectedAtoms([0]);
    board.copySelection();
    board.replaceSelectedAtoms([1]);
    for (const mode of ["setDisabled", "setReadonly"] as const) {
      board[mode](true);
      expect(board.copySelection()).toBe(false);
      expect(board.cutSelection()).toBe(false);
      expect(board.paste()).toBe(false);
      expect(board.duplicateSelection()).toBe(false);
      expect(board.selectedAtomIndices()).toEqual([1]);
      expect(board.getSketchDocument()).toEqual(before);
      expect(board.getState().canUndo).toBe(false);
      board[mode](false);
    }
    expect(new SketchBoard().paste()).toBe(false);
    board.paste();
    expect(board.graph.getAtom(6).element).toBe("N");
  });
});
