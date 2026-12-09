import { Depictor } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import { MoleculeGraph } from "../src/molecule_graph";
import { topologyFrame } from "../src/topology_frame";
import type { Bond2D, SketchTopology } from "../src/types";

type P = { x: number; y: number };

function dist(a: P, b: P): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function ring(size: number): Bond2D[] {
  return Array.from({ length: size }, (_, k) => ({
    i: k,
    j: (k + 1) % size,
    order: 1,
  }));
}

/** Phenol: an aromatic ring (Kekulé orders) with a hydroxyl on atom 0. */
const PHENOL: SketchTopology = {
  atoms: [
    ...Array.from({ length: 6 }, () => ({ element: "C" })),
    { element: "O", charge: -1 },
  ],
  bonds: [
    ...ring(6).map((bond, k) => ({ ...bond, order: k % 2 === 0 ? 2 : 1 })),
    { i: 0, j: 6, order: 1 },
  ],
};

describe("MoleculeGraph.completeTopology", () => {
  it("lays a topology out with molrs' Depictor", () => {
    const placed = MoleculeGraph.completeTopology(PHENOL, 1);
    const frame = topologyFrame(PHENOL);
    const flat = new Depictor(1).layout(frame);
    try {
      const atoms = flat.get("atoms");
      const x = atoms.copy("x") as Float64Array;
      const y = atoms.copy("y") as Float64Array;
      atoms.free();
      placed.atoms.forEach((atom, k) => {
        expect(atom.x).toBeCloseTo(x[k], 9);
        expect(atom.y).toBeCloseTo(y[k], 9);
      });
    } finally {
      flat.free();
      frame.free();
    }
  });

  it("draws a ring as a regular polygon of the bond length", () => {
    const placed = MoleculeGraph.completeTopology(
      {
        atoms: Array.from({ length: 6 }, () => ({ element: "C" })),
        bonds: ring(6),
      },
      2,
    );
    for (const b of ring(6)) {
      expect(dist(placed.atoms[b.i], placed.atoms[b.j])).toBeCloseTo(2, 6);
    }
  });

  it("carries every atom and bond property through", () => {
    const placed = MoleculeGraph.completeTopology(PHENOL);
    expect(placed.atoms[6]).toMatchObject({ element: "O", charge: -1 });
    expect(placed.bonds).toEqual(PHENOL.bonds);
    expect(placed.bonds).not.toBe(PHENOL.bonds);
  });

  it("keeps provided coordinates and lays out when any is missing", () => {
    const kept = MoleculeGraph.completeTopology({
      atoms: [
        { element: "C", x: 5, y: 5 },
        { element: "O", x: 6, y: 5, charge: -1 },
      ],
      bonds: [{ i: 0, j: 1, order: 1 }],
    });
    expect(kept.atoms).toEqual([
      { element: "C", x: 5, y: 5 },
      { element: "O", x: 6, y: 5, charge: -1 },
    ]);
    const filled = MoleculeGraph.completeTopology(
      {
        atoms: [{ element: "C", x: 5, y: 5 }, { element: "O" }],
        bonds: [{ i: 0, j: 1, order: 1 }],
      },
      1,
    );
    expect(
      filled.atoms.every((a) => Number.isFinite(a.x) && Number.isFinite(a.y)),
    ).toBe(true);
    expect(dist(filled.atoms[0], filled.atoms[1])).toBeCloseTo(1, 6);
  });

  it("rejects bonds that do not fit the atom count and bad bond lengths", () => {
    const atoms = [{ element: "C" }, { element: "C" }];
    expect(() =>
      MoleculeGraph.completeTopology({
        atoms,
        bonds: [{ i: 0, j: 2, order: 1 }],
      }),
    ).toThrow(/out of range/);
    expect(() =>
      MoleculeGraph.completeTopology({
        atoms,
        bonds: [{ i: 1, j: 1, order: 1 }],
      }),
    ).toThrow(/distinct/);
    expect(() => MoleculeGraph.completeTopology(PHENOL, 0)).toThrow();
  });
});
