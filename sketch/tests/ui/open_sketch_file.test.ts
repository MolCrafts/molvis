import { Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it, rstest } from "@rstest/core";
import { SketchBoard } from "../../src/board/sketch_board";
import { openSketchFile } from "../../src/ui/open_sketch_file";

const mol = `Acetaldehyde
  Sketch            2D

  3  2  0  0  0  0  0  0  0  0999 V2000
    2.5000   -1.2500    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    3.7500   -0.5000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    5.0000   -1.2500    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0
  1  2  1  0  0  0  0
  2  3  2  0  0  0  0
M  END`;
const sdf = `${mol}\n>  <Name>\nAcetaldehyde\n\n$$$$\n`;
const drawing = {
  atoms: [{ element: "Cl", x: 1, y: 2 }],
  bonds: [],
  annotations: [{ kind: "ellipse" as const, x: 1, y: 2, width: 2, height: 1 }],
};

describe("Open Sketch document", () => {
  it("opens a planar MOL and restores the previous drawing in one undo", () => {
    const board = new SketchBoard();
    board.loadSketchDocument(drawing);
    const before = board.getSketchDocument();
    expect(openSketchFile(board, "planar.MoL", mol)).toBeUndefined();
    const opened = board.getSketchDocument();
    expect(opened).toEqual({
      atoms: [
        { element: "C", x: 2.5, y: -1.25 },
        { element: "C", x: 3.75, y: -0.5 },
        { element: "O", x: 5, y: -1.25 },
      ],
      bonds: [
        { i: 0, j: 1, order: 1 },
        { i: 1, j: 2, order: 2 },
      ],
      annotations: [],
    });
    board.undo();
    expect(board.getSketchDocument()).toEqual(before);
    expect(board.getState().canUndo).toBe(false);
    board.redo();
    expect(board.getSketchDocument()).toEqual(opened);
  });

  it("lays out a 3D conformer and ignores trailing whitespace after the last record", () => {
    const board = new SketchBoard();
    const conformer = sdf.replace("2D", "3D").replace("0.0000 O", "1.5000 O");
    expect(
      openSketchFile(board, "embedded.sdf", `${conformer}\n `),
    ).toBeUndefined();
    const { atoms, bonds } = board.getMoleculeData();
    expect(atoms.map((atom) => atom.element)).toEqual(["C", "C", "O"]);
    expect(atoms.map(({ x, y }) => [x, y])).not.toEqual([
      [2.5, -1.25],
      [3.75, -0.5],
      [5, -1.25],
    ]);
    expect(bonds.map((bond) => bond.order)).toEqual([1, 2]);
  });

  it("reports that only the first record was opened for a multi-record SD file", () => {
    const board = new SketchBoard();
    const records = (sdf + sdf.replace("0.0000 O", "0.0000 S")).replaceAll(
      "\n",
      "\r\n",
    );
    const notice = openSketchFile(board, "two.SDF", records);
    expect(notice).toMatch(/first record/i);
    expect(board.getMoleculeData().atoms.map((a) => a.element)).toEqual([
      "C",
      "C",
      "O",
    ]);
  });

  it("still opens mixed-case Sketch JSON with artwork", () => {
    const board = new SketchBoard();
    openSketchFile(board, "figure.MOLVIS-SKETCH.JsOn", JSON.stringify(drawing));
    expect(board.getSketchDocument()).toMatchObject(drawing);
  });

  it.each([
    ["empty.mol", ""],
    ["unrelated.sdf", "Just some text"],
    ["short.mol", mol.slice(0, 100)],
    ["missing-end.mol", mol.slice(0, -6)],
    ["broken-first.sdf", `${mol.slice(0, -6)}$$$$\n${sdf}`],
    ["invalid.json", "{}"],
  ])("keeps the drawing and history intact for %s", (name, text) => {
    const board = new SketchBoard();
    board.loadSketchDocument(drawing);
    const before = board.getSketchDocument();
    expect(() => openSketchFile(board, name, text)).toThrow();
    expect(board.getSketchDocument()).toEqual(before);
    expect(board.getState().canUndo).toBe(false);
  });

  it("frees the frame after copying and when the graph rejects a duplicate bond", () => {
    const board = new SketchBoard();
    const free = rstest.spyOn(Frame.prototype, "free");
    try {
      openSketchFile(board, "first.mol", mol);
      expect(free).toHaveBeenCalledTimes(1);
      const duplicate = mol.replace("  2  3  2", "  1  2  2");
      expect(() => openSketchFile(board, "bad.mol", duplicate)).toThrow(
        /duplicate bond/,
      );
      expect(free).toHaveBeenCalledTimes(2);
    } finally {
      free.mockRestore();
    }
  });
});
