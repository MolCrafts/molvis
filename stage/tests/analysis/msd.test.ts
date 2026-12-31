import { Box, Frame, readLammpsDump } from "@molcrafts/molvis-core/molrs";
import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import "../setup_wasm";
import { computeMsd, MsdAnalyzer } from "../../src/analysis/msd";

function dump(x: number, boundary = "pp"): Frame {
  return readLammpsDump(`ITEM: TIMESTEP
0
ITEM: NUMBER OF ATOMS
1
ITEM: BOX BOUNDS ${boundary} ${boundary} ${boundary}
0 10
0 10
0 10
ITEM: ATOMS id type element x y z
1 1 Ar ${x} 4.5 4.5
`);
}

describe("MSD with simulation cells", () => {
  afterEach(() => {
    rstest.restoreAllMocks();
  });

  it.each([
    0.5, 10.5,
  ])("checks the crossing to x = %f and frees all box copies", (x) => {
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
  });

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
