import { describe, expect, it } from "@rstest/core";
import { Block, Frame, Selection } from "../src/molrs";

const N = 1_000_000;
const LIGAND = 40;
/** Cube edge (Å) giving ~0.1 atoms/Å³, the density of water. */
const EDGE = 215;

/** Deterministic xorshift in [0, 1). */
function random(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 2 ** 32;
  };
}

/** 10⁶ atoms; the last `LIGAND` sit in a 6 Å cluster at the centre. */
function solvatedLigand(): Frame {
  const next = random(7);
  const x = new Float64Array(N);
  const y = new Float64Array(N);
  const z = new Float64Array(N);
  const resName = new Array<string>(N).fill("HOH");
  for (let i = 0; i < N; i++) {
    const ligand = i >= N - LIGAND;
    const span = ligand ? 6 : EDGE;
    const offset = ligand ? EDGE / 2 - 3 : 0;
    x[i] = offset + next() * span;
    y[i] = offset + next() * span;
    z[i] = offset + next() * span;
    if (ligand) resName[i] = "LIG";
  }
  const atoms = new Block();
  atoms.set("x", x);
  atoms.set("y", y);
  atoms.set("z", z);
  atoms.set("res_name", resName);
  const frame = new Frame();
  frame.set("atoms", atoms);
  return frame;
}

describe("selection engine throughput", () => {
  it("selects within 5 Å of a ligand among 10⁶ atoms in under 200 ms", () => {
    const frame = solvatedLigand();
    const pocket = new Selection("within 5 of (res_name LIG)");
    try {
      let best = Number.POSITIVE_INFINITY;
      let picked = 0;
      for (let run = 0; run < 3; run++) {
        const start = performance.now();
        const rows = pocket.indices(frame);
        best = Math.min(best, performance.now() - start);
        picked = rows.length;
      }
      // The ligand itself plus the solvent shell around it.
      expect(picked).toBeGreaterThan(LIGAND);
      expect(picked).toBeLessThan(LIGAND + 1000);
      expect(best).toBeLessThan(200);
    } finally {
      pocket.free();
      frame.free();
    }
  });
});
