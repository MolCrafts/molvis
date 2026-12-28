import { Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import type { Residue } from "../../../src/artist/ribbon/backbone";
import {
  RESIDUES_BLOCK,
  readBackboneBlock,
  writeResidueRows,
} from "../../../src/artist/ribbon/backbone_block";

function residue(resSeq: number, oxygen: boolean): Residue {
  const at = { resName: "ALA", chainId: "A", resSeq };
  return {
    ...at,
    ca: { ...at, atomName: "CA", x: resSeq + 0.5, y: 2.5, z: 3.5 },
    c: undefined,
    n: undefined,
    o: oxygen
      ? { ...at, atomName: "O", x: resSeq + 1.5, y: 3.5, z: 4.5 }
      : undefined,
    ss: "helix",
  };
}

describe("writeResidueRows / readBackboneBlock", () => {
  it("round-trips CA positions, chain id, and SS through a frame block", () => {
    const frame = new Frame();
    writeResidueRows(
      frame,
      [1, 2, 3].map((r) => residue(r, true)),
    );
    expect(frame.get(RESIDUES_BLOCK).nRows).toBe(3);

    const chains = readBackboneBlock(frame);
    expect(chains.length).toBe(1);
    expect(chains[0].chainId).toBe("A");
    expect(chains[0].residues.length).toBe(3);

    const first = chains[0].residues[0];
    expect(first.ca).toMatchObject({ x: 1.5, y: 2.5, z: 3.5 });
    expect(first.o).toMatchObject({ x: 2.5, y: 3.5, z: 4.5 });
    expect(first.ss).toBe("helix");
    frame.free();
  });

  it("writes no block for no residues", () => {
    const frame = new Frame();
    writeResidueRows(frame, []);
    expect(frame.has(RESIDUES_BLOCK)).toBe(false);
    expect(readBackboneBlock(frame)).toEqual([]);
    frame.free();
  });

  it("marks missing O atoms as NaN and reconstructs them as undefined", () => {
    const frame = new Frame();
    writeResidueRows(
      frame,
      [1, 2].map((r) => residue(r, false)),
    );
    const chains = readBackboneBlock(frame);
    expect(chains.length).toBe(1);
    expect(chains[0].residues[0].o).toBeUndefined();
    frame.free();
  });
});
