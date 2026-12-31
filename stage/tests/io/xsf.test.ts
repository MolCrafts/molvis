import { type Frame, readPoscar } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import { loadTextTrajectory } from "../../src/io/reader";
import { writeFrame } from "../../src/io/writer";
import "../setup_wasm";

const CRYSTAL = `CRYSTAL
PRIMVEC
4 0 0
-2 3.464101616 0
0 0 6
PRIMCOORD
2 1
30 0 0 0
8 1.234567891 2.345678912 3.456789123
`;

const WATER = `MOLECULE
PRIMCOORD
3 1
8 0 0 0
1 0.9572 0 0
1 -0.2390 0.9266 0
`;

function expectCrystal(frame: Frame): void {
  const atoms = frame.get("atoms");
  const numbers = atoms.copy("atomic_number") as BigUint64Array;
  expect([...numbers]).toEqual([30n, 8n]);
  for (const [axis, value] of [
    ["x", 1.234567891],
    ["y", 2.345678912],
    ["z", 3.456789123],
  ] as const) {
    const coords = atoms.copy(axis) as Float64Array;
    expect(coords[0]).toBe(0);
    expect(coords[1]).toBeCloseTo(value, 8);
  }
  const box = frame.box!;
  expect(box.pbc()).toEqual([true, true, true]);
  const matrix = box.h();
  try {
    const h = matrix.toCopy();
    const expected = [4, -2, 0, 0, 3.464101616, 0, 0, 0, 6];
    for (const [i, value] of expected.entries()) {
      expect(h[i]).toBeCloseTo(value, 8);
    }
  } finally {
    matrix.free();
  }
}

describe("XCrySDen XSF", () => {
  it.each([
    { kind: "lowercase keywords", text: CRYSTAL.toLowerCase() },
    { kind: "mixed-case header", text: CRYSTAL.replace("CRYSTAL", "Crystal") },
    { kind: "mixed-case vectors", text: CRYSTAL.replace("PRIMVEC", "PrimVec") },
  ])("reads the periodic cell with $kind", ({ text }) => {
    const source = loadTextTrajectory(text, "crystal.xsf");
    try {
      expectCrystal(source.trajectory.get(0)!);
    } finally {
      source.dispose();
    }
  });

  it("opens lowercase molecule keywords without a cell", () => {
    const source = loadTextTrajectory(WATER.toLowerCase(), "water.xsf");
    try {
      const frame = source.trajectory.get(0)!;
      const atoms = frame.get("atoms");
      const numbers = atoms.copy("atomic_number") as BigUint64Array;
      expect([...numbers]).toEqual([8n, 1n, 1n]);
      expect(frame.box).toBeUndefined();
    } finally {
      source.dispose();
    }
  });

  it("still requires primitive vectors for a mixed-case crystal header", () => {
    const text = WATER.replace("MOLECULE", "Crystal");
    expect(() => loadTextTrajectory(text, "bad.xsf").dispose()).toThrow(/XSF/);
  });

  it("keeps species, Cartesian coordinates and a tilted cell across export", () => {
    const source = loadTextTrajectory(CRYSTAL, "crystal.xsf");
    try {
      expect(source.trajectory.length).toBe(1);
      const frame = source.trajectory.get(0)!;
      expectCrystal(frame);
      const payload = writeFrame(frame, { format: "xsf" });
      expect(payload.suggestedName).toBe("structure.xsf");
      const saved = loadTextTrajectory(
        payload.content as string,
        payload.suggestedName,
      );
      try {
        expectCrystal(saved.trajectory.get(0)!);
      } finally {
        saved.dispose();
      }
    } finally {
      source.dispose();
    }
  });

  it.each([
    { kind: "only element symbols", numbers: false },
    { kind: "atomic numbers overriding stale symbols", numbers: true },
  ])("round-trips a crystal with $kind without editing it", ({ numbers }) => {
    const frame = readPoscar(`ZnO
1
4 0 0
-2 3.464101616 0
0 0 6
Zn O
1 1
Cartesian
0 0 0
1.234567891 2.345678912 3.456789123
`);
    try {
      if (numbers) {
        const atoms = frame.get("atoms");
        atoms.set("atomic_number", BigUint64Array.of(30n, 8n));
        atoms.set("element", ["C", "H"]);
      }
      const payload = writeFrame(frame, { format: "xsf" });
      const saved = loadTextTrajectory(payload.content as string, "out.xsf");
      try {
        expectCrystal(saved.trajectory.get(0)!);
        expect(frame.get("atoms").has("atomic_number")).toBe(numbers);
        const symbols = frame.get("atoms").copy("element") as string[];
        expect([...symbols]).toEqual(numbers ? ["C", "H"] : ["Zn", "O"]);
      } finally {
        saved.dispose();
      }
    } finally {
      frame.free();
    }
  });

  it("opens a molecule without a simulation cell", () => {
    const { trajectory, dispose } = loadTextTrajectory(WATER, "water", "xsf");
    try {
      const frame = trajectory.get(0)!;
      const atoms = frame.get("atoms");
      const numbers = atoms.copy("atomic_number") as BigUint64Array;
      expect([...numbers]).toEqual([8n, 1n, 1n]);
      expect((atoms.copy("x") as Float64Array)[2]).toBeCloseTo(-0.239, 6);
      expect(frame.box).toBeUndefined();
    } finally {
      dispose();
    }
  });

  it("rejects empty and unrelated text on open with XSF context", () => {
    for (const text of ["", "1\nhelium\nHe 0 0 0\n"]) {
      expect(() => loadTextTrajectory(text, "bad.xsf")).toThrow(/XSF/);
    }
  });

  it.each([
    {
      kind: "XYZ with a PRIMCOORD title",
      text: "2\nPRIMCOORD\n1 1 0 0\n8 0 0 0\n",
    },
    { kind: "unrelated header", text: WATER.replace("MOLECULE", "notes") },
    {
      kind: "missing crystal vectors",
      text: WATER.replace("MOLECULE", "CRYSTAL"),
    },
  ])("rejects $kind even when numeric rows follow", ({ text }) => {
    expect(() => loadTextTrajectory(text, "bad.xsf").dispose()).toThrow(/XSF/);
  });
});
