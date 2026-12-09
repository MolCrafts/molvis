import { toDomainUint } from "@molcrafts/molvis-core";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { residueAtomRows } from "../../src/mode/residue_pick";

function chainA(): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", new Float64Array(5));
  atoms.set("chain", ["A", "A", "A", "A", "B"]);
  atoms.set("res_id", toDomainUint([1, 1, 2, 9, 1]));
  frame.set("atoms", atoms);
  return frame;
}

describe("residueAtomRows (ribbon residue pick)", () => {
  it("returns the atoms of the picked residue", () => {
    expect(residueAtomRows(chainA(), "A", 1)).toEqual([0, 1]);
    expect(residueAtomRows(chainA(), "B", 1)).toEqual([4]);
  });

  it("finds a residue past a chain break in the ribbon", () => {
    // The ribbon renames a chain after a gap to `A__brk1`; the atoms keep
    // their own chain id.
    expect(residueAtomRows(chainA(), "A__brk1", 9)).toEqual([3]);
  });

  it("returns nothing for a frame without residues", () => {
    expect(residueAtomRows(new Frame(), "A", 1)).toEqual([]);
  });
});
