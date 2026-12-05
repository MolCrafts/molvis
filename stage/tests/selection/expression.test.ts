import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import {
  computeFormula,
  ExpressionError,
  selectAtomRows,
  selectAtoms,
} from "../../src/selection/expression";

function typeOnlyFrame(): Frame {
  // LAMMPS data without element symbols: x/y/z + numeric type only.
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", Float64Array.of(0, 1.5, 3));
  atoms.set("y", new Float64Array(3));
  atoms.set("z", new Float64Array(3));
  atoms.set("type", ["1", "2", "1"]);
  frame.set("atoms", atoms);
  return frame;
}

/** Protein CA + CB, a two-atom ligand 4.5 Å and 9 Å away, a far water. */
function pocketFrame(): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", Float64Array.of(0, 1.5, 6, 7.5, 30));
  atoms.set("y", new Float64Array(5));
  atoms.set("z", new Float64Array(5));
  atoms.set("element", ["C", "C", "C", "Cl", "O"]);
  atoms.set("name", ["CA", "CB", "C1", "CL1", "OW"]);
  atoms.set("res_name", ["ALA", "ALA", "LIG", "LIG", "HOH"]);
  frame.set("atoms", atoms);
  return frame;
}

describe("selection expressions (molrs)", () => {
  it("evaluates a frame that carries no element column", () => {
    expect([...selectAtomRows(typeOnlyFrame(), "x > 1")]).toEqual([1, 2]);
  });

  it("selects a ligand's neighbourhood", () => {
    expect([
      ...selectAtomRows(pocketFrame(), "within 5 of (res_name LIG)"),
    ]).toEqual([1, 2, 3]);
    expect([...selectAtoms(pocketFrame(), "name C*")]).toEqual([1, 1, 1, 1, 0]);
  });

  it("reads $name masks", () => {
    const site = Uint8Array.of(1, 1, 0, 0, 1);
    expect([
      ...selectAtomRows(pocketFrame(), "$site and element C", { site }),
    ]).toEqual([0, 1]);
  });

  it("reports a column the frame lacks with its span", () => {
    const run = () => selectAtoms(typeOnlyFrame(), "x > 0 and charge > 0");
    expect(run).toThrow(ExpressionError);
    expect(run).toThrow(/no atom column 'charge'/);
    try {
      run();
    } catch (error) {
      const { start, end } = error as ExpressionError;
      expect([start, end]).toEqual([10, 16]);
    }
  });

  it("reports a syntax error as an ExpressionError", () => {
    expect(() => selectAtoms(typeOnlyFrame(), "x >")).toThrow(ExpressionError);
  });

  it("refuses JavaScript instead of running it", () => {
    expect(() => selectAtoms(typeOnlyFrame(), "(() => true)()")).toThrow(
      ExpressionError,
    );
  });

  it("computes one value per atom", () => {
    expect([...computeFormula(typeOnlyFrame(), "x * 2 + 1")]).toEqual([
      1, 4, 7,
    ]);
    expect([...computeFormula(pocketFrame(), "res_name LIG")]).toEqual([
      0, 0, 1, 1, 0,
    ]);
  });
});
