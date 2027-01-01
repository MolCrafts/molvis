import { Box, Frame, readLammpsDump } from "@molcrafts/molvis-core/molrs";
import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import "../setup_wasm";
import { computeMsd, MsdAnalyzer } from "../../src/analysis/msd";

function dump(
  x: number,
  boundary = "pp",
  { z = 4.5, zBoundary = boundary, lx = 10 } = {},
): Frame {
  return readLammpsDump(`ITEM: TIMESTEP
0
ITEM: NUMBER OF ATOMS
1
ITEM: BOX BOUNDS ${boundary} ${boundary} ${zBoundary}
0 ${lx}
0 10
0 10
ITEM: ATOMS id type element x y z
1 1 Ar ${x} 4.5 ${z}
`);
}

describe("MSD with simulation cells", () => {
  afterEach(() => {
    rstest.restoreAllMocks();
  });

  it.each([0.5, 10.5])(
    "checks the crossing to x = %f and frees all box copies",
    (x) => {
      const getBox = rstest.spyOn(Frame.prototype, "box", "get");
      const free = rstest.spyOn(Box.prototype, "free");
      const frames = [dump(9.5), dump(x)];
      try {
        if (x === 0.5) {
          expect(() => computeMsd(frames)).toThrow(
            /wrapped.*Unwrap trajectories/,
          );
        } else {
          expect(computeMsd(frames)?.frames.map((row) => row.mean)).toEqual([
            0, 1,
          ]);
        }
        expect(getBox.mock.results).toHaveLength(frames.length);
        for (const { value } of getBox.mock.results) {
          expect(free.mock.contexts).toContain(value);
        }
      } finally {
        for (const frame of frames) frame.free();
      }
    },
  );

  it.each([
    // The slab repeats in x and y. Motion along z always contributes in full.
    { lx: 10, zBoundary: "ff", start: [9, 1], end: [9, 9], expected: 64 },
    { lx: 10, zBoundary: "ff", start: [9, 1], end: [10, 9], expected: 65 },
    { lx: 10, zBoundary: "ff", start: [9, 1], end: [0, 1], expected: null },
    { lx: 10, zBoundary: "ff", start: [9, 1], end: [0, 9], expected: null },
    // A 10 Å step along the 100 Å edge is only a tenth of that edge.
    { lx: 100, zBoundary: "pp", start: [95, 5], end: [105, 5], expected: 100 },
    { lx: 100, zBoundary: "pp", start: [95, 5], end: [5, 5], expected: null },
    // The diagonal step (4, 0, 4) is the minimum image in a 10 Å cube.
    { lx: 10, zBoundary: "pp", start: [8, 8], end: [12, 12], expected: 32 },
    { lx: 10, zBoundary: "pp", start: [8, 8], end: [2, 2], expected: null },
  ])(
    "checks periodic crossings for x,z from $start to $end",
    ({ lx, zBoundary, start, end, expected }) => {
      const frames = [start, end].map(([x, z]) =>
        dump(x, "pp", { z, zBoundary, lx }),
      );
      try {
        if (expected === null) {
          expect(() => computeMsd(frames)).toThrow(
            /wrapped.*Unwrap trajectories/,
          );
        } else {
          expect(computeMsd(frames)?.frames.map((row) => row.mean)).toEqual([
            0,
            expected,
          ]);
        }
      } finally {
        for (const frame of frames) frame.free();
      }
    },
  );

  it("forgets the periodic cells on reset and accepts a nonperiodic jump", () => {
    const analyzer = new MsdAnalyzer();
    const frames = [dump(9.5), dump(0.5), dump(9.5, "ff"), dump(0.5, "ff")];
    try {
      analyzer.feed(frames[0]);
      analyzer.feed(frames[1]);
      analyzer.reset();
      analyzer.feed(frames[2]);
      analyzer.feed(frames[3]);
      expect(analyzer.result().frames.map((row) => row.mean)).toEqual([0, 81]);
    } finally {
      analyzer.dispose();
      for (const frame of frames) frame.free();
    }
  });
});
