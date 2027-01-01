import { Frame, SmilesIr } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it, rstest } from "@rstest/core";
import { SketchBoard } from "../../src/board/sketch_board";

describe("SketchBoard SMILES", () => {
  it("places ethanol past the existing drawing and undoes only the insertion", () => {
    const board = new SketchBoard();
    board.loadSketchDocument({
      atoms: [{ element: "Cl", x: 4, y: 7, charge: -1, color: "#448822" }],
      bonds: [],
      annotations: [{ kind: "rectangle", x: 8, y: 6, width: 3, height: 2 }],
    });
    const before = board.getSketchDocument();
    board.insertSmiles("  CCO\n");
    const after = board.getSketchDocument();
    expect(after.annotations).toEqual(before.annotations);
    expect(after.atoms[0]).toEqual(before.atoms[0]);
    expect(after.atoms.slice(1).map((atom) => atom.element)).toEqual([
      "C",
      "C",
      "O",
    ]);
    for (const { x, y } of after.atoms.slice(1)) {
      expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
      expect(x).toBeGreaterThan(11);
    }
    expect(after.bonds).toEqual([
      { i: 1, j: 2, order: 1 },
      { i: 2, j: 3, order: 1 },
    ]);
    board.undo();
    expect(board.getSketchDocument()).toEqual(before);
    expect(board.getState().canUndo).toBe(false);
    board.redo();
    expect(board.getSketchDocument()).toEqual(after);
  });

  it("localizes aromatic bonds at every carbon, including after copying", () => {
    const board = new SketchBoard();
    board.insertSmiles("c1ccccc1");
    const copy = new SketchBoard();
    copy.insertSmiles(board.toSmiles());
    for (const drawing of [board, copy]) {
      const { atoms, bonds } = drawing.getMoleculeData();
      expect(atoms).toHaveLength(6);
      expect(bonds).toHaveLength(6);
      for (const [index, { element }] of atoms.entries()) {
        expect(element).toBe("C");
        const incident = bonds.filter(({ i, j }) => i === index || j === index);
        expect(incident.map(({ order }) => order).sort()).toEqual([1, 2]);
      }
    }
  });

  it("copies interleaved components with local bond indices, orders and charges", () => {
    const board = new SketchBoard();
    board.loadMoleculeData({
      atoms: [
        { element: "C", x: 0, y: 0 },
        { element: "N", x: 3, y: 0, charge: 1, hydrogens: 4 },
        { element: "N", x: 1, y: 0 },
        { element: "Cl", x: 4, y: 0, charge: -1 },
      ],
      bonds: [{ i: 0, j: 2, order: 3 }],
    });
    const copy = new SketchBoard();
    copy.insertSmiles(board.toSmiles());
    const { atoms, bonds } = copy.getMoleculeData();
    expect(atoms).toHaveLength(4);
    expect(atoms).toContainEqual(
      expect.objectContaining({ element: "N", charge: 1, hydrogens: 4 }),
    );
    expect(atoms).toContainEqual(
      expect.objectContaining({ element: "Cl", charge: -1 }),
    );
    expect(bonds).toHaveLength(1);
    const [{ i, j, order }] = bonds;
    expect(order).toBe(3);
    expect([atoms[i].element, atoms[j].element].sort()).toEqual(["C", "N"]);
    expect(atoms[i].charge ?? 0).toBe(0);
    expect(atoms[j].charge ?? 0).toBe(0);
    expect(board.getState().canUndo).toBe(false);
  });

  it("preserves drawn H atoms and leaves ordinary carbon hydrogens implicit", () => {
    const board = new SketchBoard();
    board.insertSmiles("[H]O[H].C[NH3+]");
    const text = board.toSmiles();
    expect(text).not.toContain("[C]");
    const copy = new SketchBoard();
    copy.insertSmiles(text);
    const { atoms, bonds } = copy.getMoleculeData();
    expect(atoms.map((atom) => atom.element).sort()).toEqual([
      "C",
      "H",
      "H",
      "N",
      "O",
    ]);
    expect(atoms.find((atom) => atom.element === "N")).toMatchObject({
      charge: 1,
      hydrogens: 3,
    });
    expect(bonds).toHaveLength(3);
  });

  it("keeps the document, selection and redo history after invalid input", () => {
    const board = new SketchBoard();
    expect(board.toSmiles()).toBe("");
    board.drawAtom({ element: "O", x: 0, y: 0 });
    board.drawAtom({ element: "F", x: 1, y: 0 });
    board.undo();
    board.replaceSelectedAtoms([0]);
    const before = board.getSketchDocument();
    for (const text of ["", " \t\n", "not SMILES", "C1CC", "CCO.", "C1C1"]) {
      expect(() => board.insertSmiles(text)).toThrow();
      expect(board.getSketchDocument()).toEqual(before);
      expect(board.selectedAtomIndices()).toEqual([0]);
    }
    board.redo();
    expect(board.getState().atomCount).toBe(2);
  });

  it("does not insert into disabled or read-only boards", () => {
    const board = new SketchBoard();
    board.setDisabled(true);
    board.insertSmiles("CCO");
    board.setDisabled(false);
    board.setReadonly(true);
    board.insertSmiles("CCO");
    expect(board.getState()).toMatchObject({ atomCount: 0, canUndo: false });
  });

  it("releases both handles even if graph validation or text emission fails", () => {
    const board = new SketchBoard();
    const frames = rstest.spyOn(Frame.prototype, "free");
    const irs = rstest.spyOn(SmilesIr.prototype, "free");
    const emit = rstest.spyOn(SmilesIr.prototype, "toString");
    try {
      board.insertSmiles("CCO");
      expect(() => board.insertSmiles("C1C1")).toThrow();
      emit.mockImplementationOnce(() => {
        throw new Error("cannot emit");
      });
      expect(() => board.toSmiles()).toThrow("cannot emit");
      expect(board.toSmiles()).toBeTruthy();
      // Two of the six are the frames laying out CCO.
      expect(frames).toHaveBeenCalledTimes(6);
      expect(irs).toHaveBeenCalledTimes(4);
    } finally {
      emit.mockRestore();
      frames.mockRestore();
      irs.mockRestore();
    }
  });
});
