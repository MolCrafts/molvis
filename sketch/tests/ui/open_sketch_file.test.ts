import { Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it, rstest } from "@rstest/core";
import { SketchBoard } from "../../src/board/sketch_board";
import { MoleculeGraph } from "../../src/molecule_graph";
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

  it.each([
    ["aromatic.mol", "444444"],
    ["aromatic.sdf", "444444"],
    ["kekule.sdf", "121212"],
    ["other-phase.mol", "212121"],
  ])("opens the ring and nitrile bond orders in %s", (name, ring) => {
    const board = new SketchBoard();
    const benzonitrile = `Benzonitrile
  Sketch            2D

  8  8  0  0  0  0  0  0  0  0999 V2000
    1.4000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    0.7000    1.2124    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
   -0.7000    1.2124    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
   -1.4000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
   -0.7000   -1.2124    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    0.7000   -1.2124    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    2.8000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    4.0000    0.0000    0.0000 N   0  0  0  0  0  0  0  0  0  0  0  0
  1  2  ${ring[0]}  0
  2  3  ${ring[1]}  0
  3  4  ${ring[2]}  0
  4  5  ${ring[3]}  0
  5  6  ${ring[4]}  0
  6  1  ${ring[5]}  0
  1  7  1  0
  7  8  3  0
M  END`;
    const tail = name.endsWith(".sdf") ? `\n$$$$\n${sdf}` : "";
    openSketchFile(board, name, benzonitrile + tail);
    const orders = board.getMoleculeData().bonds.map((bond) => bond.order);
    expect(orders.slice(6)).toEqual([1, 3]);
    // Either Kekulé phase is valid when the file marks the ring aromatic.
    const allowed = ring === "444444" ? ["121212", "212121"] : [ring];
    expect(allowed).toContain(orders.slice(0, 6).join(""));
  });

  it.each(["H", "D", "T", "Cl", "*", "R#"])(
    "keeps a %s substituent when localizing an aromatic ring",
    (symbol) => {
      const board = new SketchBoard();
      const group = symbol === "R#" ? "M  RGP  1   7   1\n" : "";
      const phenyl = `Substituted benzene
  Sketch            2D

  7  7  0  0  0  0  0  0  0  0999 V2000
    1.4000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    0.7000    1.2124    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
   -0.7000    1.2124    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
   -1.4000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
   -0.7000   -1.2124    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    0.7000   -1.2124    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    2.5000    0.0000    0.0000 ${symbol.padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0
  1  2  4  0
  2  3  4  0
  3  4  4  0
  4  5  4  0
  5  6  4  0
  6  1  4  0
  1  7  1  0
${group}M  END`;
      openSketchFile(board, "phenyl.mol", phenyl);
      const { atoms, bonds } = board.getMoleculeData();
      expect(atoms[6]).toMatchObject({ element: symbol, x: 2.5, y: 0 });
      expect(bonds[6]).toEqual({ i: 0, j: 6, order: 1 });
      const ring = bonds.slice(0, 6).map((bond) => bond.order);
      expect(["121212", "212121"]).toContain(ring.join(""));
    },
  );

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

  it.each([
    ["title.mol", mol.replace("Acetaldehyde", "M  END")],
    ["comment.sdf", mol.replace("\n\n", "\nM  END\n")],
  ])("does not count a header line as the terminator in %s", (name, text) => {
    const board = new SketchBoard();
    board.loadSketchDocument(drawing);
    const before = board.getSketchDocument();
    const truncated = text.slice(0, -6);
    const tail = name.endsWith(".sdf") ? `$$$$\n${sdf}` : "";
    expect(() => openSketchFile(board, name, truncated + tail)).toThrow();
    expect(board.getSketchDocument()).toEqual(before);
    expect(board.getState().canUndo).toBe(false);
    openSketchFile(board, name, `${text}\n${tail}`);
    expect(board.getMoleculeData().atoms).toHaveLength(3);
  });

  it("frees the frame after copying and when the graph rejects it", () => {
    const board = new SketchBoard();
    const free = rstest.spyOn(Frame.prototype, "free");
    try {
      openSketchFile(board, "first.mol", mol);
      expect(free).toHaveBeenCalledTimes(1);
      rstest
        .spyOn(MoleculeGraph.prototype, "fromFrame")
        .mockImplementationOnce(() => {
          throw new Error("rejected");
        });
      expect(() => openSketchFile(board, "bad.mol", mol)).toThrow("rejected");
      expect(free).toHaveBeenCalledTimes(2);
    } finally {
      free.mockRestore();
    }
  });
});
