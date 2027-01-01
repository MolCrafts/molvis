import { describe, expect, it } from "@rstest/core";
import { DEFAULT_BOND_SCREEN_PX } from "../../src/board/coords";
import { SketchBoard } from "../../src/board/sketch_board";
import { centroid, distance } from "../../src/geometry/plane";
import { DEFAULT_BOND_LENGTH } from "../../src/geometry/snap";

describe("SketchBoard draw verbs", () => {
  it("drawAtom returns the new index and undo removes it", () => {
    const board = new SketchBoard();
    const index = board.drawAtom({ element: "O", x: 1, y: 2, charge: 0 });
    expect(index).toBe(0);
    expect(board.getMoleculeData().atoms[0]).toMatchObject({
      element: "O",
      x: 1,
      y: 2,
    });
    board.undo();
    expect(board.getMoleculeData()).toEqual({ atoms: [], bonds: [] });
  });

  it("drawBond connects two drawn atoms and undo removes the bond", () => {
    const board = new SketchBoard();
    const i = board.drawAtom({ element: "C", x: 0, y: 0 });
    const j = board.drawAtom({ element: "C", x: 1, y: 0 });
    const bond = board.drawBond({ i, j, order: 2, stereo: "none" });
    expect(bond).toBe(0);
    expect(board.getMoleculeData().bonds).toEqual([
      { i: 0, j: 1, order: 2, stereo: "none" },
    ]);
    board.undo();
    expect(board.getMoleculeData().bonds).toEqual([]);
  });

  it("edits atom display text without changing its element or bonds", () => {
    const board = new SketchBoard();
    board.loadSketchDocument({
      atoms: [
        { element: "N", x: 0, y: 0 },
        { element: "C", x: 1, y: 0 },
      ],
      bonds: [{ i: 0, j: 1, order: 1 }],
      annotations: [],
    });
    const before = board.getSketchDocument();
    board.setAtomLabelDraft({ index: 0, text: "N draft" });
    expect(board.getSketchDocument()).toEqual(before);
    expect(board.toSvg()).not.toContain("N draft");
    board.setAtomLabelDraft(null);

    board.updateAtomLabel(0, "N<&");
    const edited = board.getSketchDocument();
    expect(edited.atoms[0]).toEqual({ ...before.atoms[0], label: "N<&" });
    expect(edited.bonds).toEqual(before.bonds);
    expect(board.toSvg()).toContain("N&lt;&amp;");
    board.undo();
    expect(board.getSketchDocument()).toEqual(before);
    board.redo();
    expect(board.getSketchDocument()).toEqual(edited);
    board.loadSketchDocument(edited);
    expect(board.getSketchDocument()).toEqual(edited);
    board.updateAtomLabel(0, " ");
    expect(board.getSketchDocument()).toEqual(before);
  });

  it("drawChain places carbon bonds of order 1 and ignores the toolbar bond order", () => {
    const board = new SketchBoard({ bondChainStep: 1 });
    board.setBondOrder(2);
    board.drawChain(0, 0, 3, 0);
    const data = board.getMoleculeData();
    expect(data.atoms.length).toBeGreaterThan(1);
    expect(data.atoms.every((atom) => atom.element === "C")).toBe(true);
    expect(data.bonds.every((bond) => bond.order === 1)).toBe(true);
    expect(data.atoms.every((atom) => atom.color === undefined)).toBe(true);
    expect(data.bonds.every((bond) => bond.color === undefined)).toBe(true);
    board.undo();
    expect(board.getMoleculeData()).toEqual({ atoms: [], bonds: [] });
  });

  it("drawChain from a start atom ignores x0 and y0", () => {
    const board = new SketchBoard({ bondChainStep: 1 });
    const start = board.drawAtom({ element: "N", x: 0, y: 0 });
    board.drawChain(99, 99, 3, 0, start);
    const data = board.getMoleculeData();
    expect(data.atoms[0]).toMatchObject({ element: "N", x: 0, y: 0 });
    expect(data.atoms.slice(1).every((atom) => atom.element === "C")).toBe(
      true,
    );
    expect(data.bonds.every((bond) => bond.order === 1)).toBe(true);
  });

  it("deleteSelection removes the selected atom as one undo step", () => {
    const board = new SketchBoard();
    board.drawAtom({ element: "C", x: 0, y: 0 });
    board.drawAtom({ element: "O", x: 1, y: 0 });
    board.replaceSelectedAtoms([1]);
    board.deleteSelection();
    expect(board.getMoleculeData().atoms).toEqual([
      { element: "C", x: 0, y: 0 },
    ]);
    expect(board.selectedAtomIndices()).toEqual([]);
    board.undo();
    expect(board.getMoleculeData().atoms).toHaveLength(2);
  });
});

describe("SketchBoard benzene tool", () => {
  for (const side of [-1, 1]) {
    it(`fuses on a ${side < 0 ? "double" : "single"} bond as one edit`, () => {
      const board = new SketchBoard();
      board.setRingTemplate(6, "benzene");
      board.placeRingAt(0, 0);
      const original = board.getMoleculeData();
      board.placeRingAt(side * Math.sqrt(3) * DEFAULT_BOND_LENGTH, 0);
      const fused = board.getMoleculeData();
      expect(fused.atoms.map((a) => a.element)).toEqual(Array(10).fill("C"));
      expect(fused.bonds).toHaveLength(11);
      expect(fused.bonds.filter((b) => b.order === 2)).toHaveLength(5);
      for (const index of fused.atoms.keys()) {
        const bonds = fused.bonds.filter((b) => b.i === index || b.j === index);
        expect(bonds.filter((b) => b.order === 2)).toHaveLength(1);
        expect(bonds.reduce((sum, b) => sum + b.order, 0)).toBeLessThanOrEqual(
          4,
        );
      }
      board.undo();
      expect(board.getMoleculeData()).toEqual(original);
      board.redo();
      expect(board.getMoleculeData()).toEqual(fused);
    });
  }

  it("leaves the drawing and redo history intact when two singles cannot fit", () => {
    const board = new SketchBoard();
    board.loadMoleculeData({
      atoms: [
        { element: "C", x: 0, y: -DEFAULT_BOND_LENGTH },
        { element: "N", x: 0, y: -2 * DEFAULT_BOND_LENGTH },
      ],
      bonds: [{ i: 0, j: 1, order: 3 }],
    });
    const before = board.getSketchDocument();
    board.drawAtom({ element: "O", x: 3, y: 0 });
    board.undo();
    board.placeRingAt(0, 0);
    expect(board.getSketchDocument()).toEqual(before);
    expect(board.getState()).toMatchObject({ canUndo: false, canRedo: true });
    board.redo();
    expect(board.getMoleculeData().atoms[2].element).toBe("O");
  });
});

describe("SketchBoard.cleanUpStructure", () => {
  it("regularizes the whole drawing around its atom centroid in one undo step", () => {
    const board = new SketchBoard();
    board.loadSketchDocument({
      atoms: [
        { element: "C", x: 5, y: -4, port: "<" },
        { element: "C", x: 5, y: -4 },
        { element: "C", x: 7, y: -8 },
        { element: "C", x: 9, y: -5 },
        { element: "C", x: 8, y: -6 },
        { element: "C", x: 5.125, y: -2 },
        { element: "C", x: 3, y: -3, label: "CH₂" },
        {
          element: "N",
          x: 2,
          y: -7,
          charge: 1,
          hydrogens: 3,
          color: "#2244aa",
        },
        { element: "Cl", x: 12, y: -1, charge: -1 },
      ],
      bonds: [
        { i: 0, j: 1, order: 1 },
        { i: 1, j: 2, order: 2 },
        { i: 2, j: 3, order: 1 },
        { i: 3, j: 4, order: 1 },
        { i: 4, j: 5, order: 1 },
        { i: 5, j: 0, order: 1 },
        { i: 5, j: 6, order: 1, stereo: "up", color: "#aa4433" },
        { i: 7, j: 6, order: 1, stereo: "down" },
      ],
      annotations: [{ kind: "ellipse", x: 20, y: 7, width: 2, height: 1 }],
    });
    board.replaceSelectedAtoms([0, 1]);
    const before = board.getSketchDocument();
    let state = board.getState();
    board.subscribe((next) => {
      state = next;
    });
    board.cleanUpStructure();
    const after = board.getSketchDocument();
    expect(state).toEqual(board.getState());
    expect(state.canUndo).toBe(true);
    expect(after.annotations).toEqual(before.annotations);
    expect(after.bonds).toEqual(before.bonds);
    expect(after.atoms).toHaveLength(before.atoms.length);
    after.atoms.forEach((atom, index) => {
      const { x, y } = atom;
      expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
      expect(atom).toEqual({ ...before.atoms[index], x, y });
    });
    expect(centroid(after.atoms).x).toBeCloseTo(centroid(before.atoms).x, 10);
    expect(centroid(after.atoms).y).toBeCloseTo(centroid(before.atoms).y, 10);
    for (const { i, j } of after.bonds) {
      expect(distance(after.atoms[i], after.atoms[j])).toBeCloseTo(
        DEFAULT_BOND_LENGTH,
        10,
      );
    }
    const ring = after.atoms.slice(0, 6);
    for (const atom of ring) {
      expect(distance(atom, centroid(ring))).toBeCloseTo(
        DEFAULT_BOND_LENGTH,
        10,
      );
    }
    board.undo();
    expect(board.getSketchDocument()).toEqual(before);
    expect(board.getState().canUndo).toBe(false);
    board.redo();
    expect(board.getSketchDocument()).toEqual(after);
  });

  it("leaves history alone without atoms or editing permission", () => {
    const board = new SketchBoard();
    board.cleanUpStructure();
    expect(board.getState().canUndo).toBe(false);
    board.loadSketchDocument({
      atoms: [],
      bonds: [],
      annotations: [{ kind: "ellipse", x: 1, y: 2, width: 2, height: 1 }],
    });
    board.cleanUpStructure();
    expect(board.getState().canUndo).toBe(false);
    board.loadMoleculeData({
      atoms: [
        { element: "C", x: 0, y: 0 },
        { element: "O", x: 4, y: 3 },
      ],
      bonds: [{ i: 0, j: 1, order: 2 }],
    });
    const before = board.getMoleculeData();
    board.setDisabled(true);
    board.cleanUpStructure();
    expect(board.getState().canUndo).toBe(false);
    expect(board.getMoleculeData()).toEqual(before);
    board.setDisabled(false);
    board.setReadonly(true);
    board.cleanUpStructure();
    expect(board.getState().canUndo).toBe(false);
    expect(board.getMoleculeData()).toEqual(before);
  });
});

describe("Interactive figure placement", () => {
  it("selects the new figure after drawing and keeps locked drawing active", () => {
    const board = new SketchBoard();
    const shape = { kind: "ellipse" as const, x: 1, y: 2, width: 2, height: 2 };
    board.setTool("annotation");
    board.placeAnnotation(shape);
    expect(board.getState()).toMatchObject({
      tool: "select",
      selectedAnnotationCount: 1,
    });
    expect(board.getSelectedAnnotation()?.item).toMatchObject(shape);
    board.setTool("annotation");
    board.setFigureToolLocked(true);
    board.placeAnnotation({ ...shape, x: 5 });
    expect(board.getState()).toMatchObject({
      tool: "annotation",
      figureToolLocked: true,
      selectedAnnotationCount: 0,
    });
    board.undo();
    expect(board.getSketchDocument().annotations).toHaveLength(1);
    board.setFigureToolLocked(false);
    expect(board.getTool()).toBe("select");
  });

  it("leaves an unfinished text draft out of history, documents and export", () => {
    const board = new SketchBoard();
    const text = {
      kind: "text" as const,
      x: 1,
      y: 2,
      label: { text: "Draft", size: 0.6 },
    };
    board.setAnnotationDraft({ item: text });
    expect(board.getState().canUndo).toBe(false);
    expect(board.getSketchDocument().annotations).toEqual([]);
    expect(board.toSvg()).not.toContain("Draft");
    board.setAnnotationDraft(null);
    board.placeAnnotation(text);
    expect(board.toSvg()).toContain("Draft");
    board.undo();
    expect(board.getSketchDocument().annotations).toEqual([]);
  });
});

describe("Sketch figure documents", () => {
  it("picks rotated bracket edges and saves the angle as an undoable edit", () => {
    const board = new SketchBoard();
    board.setTool("select");
    const bracket = {
      kind: "bracket" as const,
      variant: "round" as const,
      x: 0,
      y: 0,
      width: 6,
      height: 2,
      cornerLabels: { bottomRight: { text: "7", size: 1 } },
    };
    const index = board.drawAnnotation(bracket);
    const leftEdge = { x: -3, y: 0 };
    const topEdge = { x: 0, y: 3 };
    const hit = { kind: "annotation", index };
    expect(board.hitAt(leftEdge)).toEqual(hit);
    expect(board.hitAt(topEdge)).toEqual({ kind: "none" });
    board.updateAnnotation(index, { ...bracket, rotation: 450 });
    expect(board.hitAt(leftEdge)).toEqual({ kind: "none" });
    expect(board.hitAt(topEdge)).toEqual(hit);
    expect(board.hitAt({ x: -1.5, y: -3.16 })).toEqual(hit);
    const saved = board.getSketchDocument();
    expect(saved.annotations[index]).toMatchObject({ rotation: 90 });
    board.undo();
    expect(board.hitAt(leftEdge)).toEqual(hit);
    board.redo();
    expect(board.hitAt(topEdge)).toEqual(hit);
    board.loadSketchDocument(saved);
    expect(board.hitAt(topEdge)).toEqual(hit);
    expect(() =>
      board.updateAnnotation(index, { ...bracket, rotation: Infinity }),
    ).toThrow(/rotation/);
    expect(board.getSketchDocument()).toEqual(saved);
  });

  it("loads label-only brackets and picks an individual corner label", () => {
    const board = new SketchBoard();
    const bracket = {
      kind: "bracket" as const,
      variant: "none" as const,
      x: 0,
      y: 0,
      width: 4,
      height: 3,
      cornerLabels: { topLeft: { text: "ABC", size: 1 } },
    };
    board.loadSketchDocument({ atoms: [], bonds: [], annotations: [bracket] });
    board.setTool("select");

    expect(board.getSketchDocument().annotations[0]).toMatchObject(bracket);
    expect(board.hitAt({ x: -3, y: 1.5 })).toEqual({
      kind: "annotation",
      index: 0,
    });
    board.updateAnnotation(0, { ...bracket, cornerLabels: {} });
    expect(board.hitAt({ x: -3, y: 1.5 })).toEqual({ kind: "none" });
    board.undo();
    expect(board.hitAt({ x: -3, y: 1.5 })).toEqual({
      kind: "annotation",
      index: 0,
    });
  });

  it("clears the structure and annotations in one undo step", () => {
    const board = new SketchBoard();
    board.drawAtom({ element: "O", x: 0, y: 0 });
    board.drawAnnotation({
      kind: "text",
      x: 2,
      y: 1,
      label: { text: "PEGM", size: 0.6 },
    });
    const drawing = board.getSketchDocument();
    expect(board.getMoleculeData()).toEqual({
      atoms: drawing.atoms,
      bonds: [],
    });
    board.clear();
    expect(board.hasContent()).toBe(false);
    board.undo();
    expect(board.getSketchDocument()).toEqual(drawing);
    board.redo();
    expect(board.hasContent()).toBe(false);
  });

  it("reopens a drawing atomically and undoes a subsequent replacement", () => {
    const board = new SketchBoard();
    const drawing = {
      atoms: [{ element: "N", x: 0, y: 0 }],
      bonds: [],
      annotations: [
        {
          kind: "ellipse" as const,
          x: 2,
          y: 0,
          width: 1,
          height: 1,
          fill: "#117733",
        },
      ],
    };
    board.loadSketchDocument(drawing);
    const before = board.getSketchDocument();
    drawing.annotations[0].x = 8;
    expect(board.getSketchDocument()).toEqual(before);
    expect(() =>
      board.updateSketchDocument({
        atoms: [],
        bonds: [],
        annotations: [{ ...drawing.annotations[0], width: 0 }],
      }),
    ).toThrow(/width and height/);
    expect(board.getSketchDocument()).toEqual(before);
    expect(board.getState().canUndo).toBe(false);
    board.updateSketchDocument({
      atoms: [],
      bonds: [],
      annotations: drawing.annotations,
    });
    expect(board.getState()).toMatchObject({
      atomCount: 0,
      annotationCount: 1,
      canUndo: true,
    });
    board.undo();
    expect(board.getSketchDocument()).toEqual(before);
  });

  it("fits artwork outside the molecular graph in a narrow viewport", () => {
    const board = new SketchBoard();
    board.viewport.resize(240, 160, 1);
    board.drawAtom({ element: "O", x: 0, y: 0 });
    board.drawAnnotation({
      kind: "rectangle",
      x: 40,
      y: 0,
      width: 10,
      height: 4,
    });
    board.fitToView();
    expect(board.viewport.docToScreen(0, 0).x).toBeGreaterThan(40);
    expect(board.viewport.docToScreen(45, 0).x).toBeLessThan(200);
  });
});

describe("Document unit: the ångström", () => {
  const bondLengths = (board: SketchBoard) => {
    const { atoms, bonds } = board.getMoleculeData();
    return bonds.map(({ i, j }) => {
      const a = board.viewport.docToScreen(atoms[i].x, atoms[i].y);
      const b = board.viewport.docToScreen(atoms[j].x, atoms[j].y);
      return {
        doc: Math.hypot(atoms[j].x - atoms[i].x, atoms[j].y - atoms[i].y),
        px: Math.hypot(b.x - a.x, b.y - a.y),
      };
    });
  };

  it("draws default bonds 1.54 Å long and 30 px on screen at the default zoom", () => {
    const chain = new SketchBoard();
    chain.drawChain(0, 0, 10, 0);
    const ring = new SketchBoard();
    ring.placeRingAt(0, 0);
    for (const board of [chain, ring]) {
      const lengths = bondLengths(board);
      expect(lengths.length).toBeGreaterThan(1);
      for (const { doc, px } of lengths) {
        expect(doc).toBeCloseTo(1.54, 9);
        expect(px).toBeCloseTo(DEFAULT_BOND_SCREEN_PX, 9);
      }
    }
  });

  it("keeps the atom hit radius at 12.6 px on screen at the default zoom", () => {
    const board = new SketchBoard();
    board.setTool("select");
    board.drawAtom({ element: "C", x: 0, y: 0 });
    const origin = board.viewport.docToScreen(0, 0);
    const at = (px: number) =>
      board.hitAt(board.viewport.screenToDoc(origin.x + px, origin.y));
    expect(at(12)).toEqual({ kind: "atom", index: 0 });
    expect(at(13.5)).toEqual({ kind: "none" });
  });
});
