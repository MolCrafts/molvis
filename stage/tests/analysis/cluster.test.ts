import "../setup_wasm";
import { toDomainUint } from "@molcrafts/molvis-core";
import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import { computeClusters } from "../../src/analysis/cluster";

function chain(x = [0, 1, 2]): Frame {
  const atoms = new Block();
  atoms.set("x", new Float64Array(x));
  atoms.set("y", new Float64Array(x.length));
  atoms.set("z", new Float64Array(x.length));
  const bonds = new Block();
  const rows = [...x.keys()];
  bonds.set("atomi", toDomainUint(rows.slice(0, -1)));
  bonds.set("atomj", toDomainUint(rows.slice(1)));
  const frame = new Frame();
  frame.set("atoms", atoms);
  frame.set("bonds", bonds);
  return frame;
}

for (const mode of ["cutoff", "bonds"] as const) {
  describe(`computeClusters selection in ${mode} mode`, () => {
    const params = { mode, rMax: 1.1 };

    it("cannot connect two atoms through an unselected neighbor", () => {
      const result = computeClusters(chain(), {
        ...params,
        selectedIndices: [2, 0],
      });
      expect(result?.nParticles).toBe(3);
      expect(result?.numClusters).toBe(2);
      expect(result?.clusterSizes).toEqual(new Uint32Array([1, 1]));
      expect(result?.clusterIdx).toEqual(new Int32Array([0, -1, 1]));
    });

    it("treats a complete selection like the whole frame", () => {
      const frame = chain();
      const whole = computeClusters(frame, params);
      expect(whole?.clusterSizes).toEqual(new Uint32Array([3]));
      expect(
        computeClusters(frame, { ...params, selectedIndices: [2, 0, 1] }),
      ).toEqual(whole);
    });

    it("leaves every atom unassigned for an empty selection", () => {
      const result = computeClusters(chain(), { mode, selectedIndices: [] });
      expect(result?.numClusters).toBe(0);
      expect(result?.clusterSizes).toHaveLength(0);
      expect(result?.clusterIdx).toEqual(new Int32Array([-1, -1, -1]));
    });

    it("ignores invalid and duplicate row indices", () => {
      const result = computeClusters(chain(), {
        ...params,
        selectedIndices: [-1, 1.5, 3, 2, 2, Number.NaN],
      });
      expect(result?.clusterIdx).toEqual(new Int32Array([-1, -1, 0]));
      expect(result?.clusterSizes).toEqual(new Uint32Array([1]));
    });

    it("maps size-sorted clusters back to the original rows", () => {
      const result = computeClusters(chain([0, 1, 2, 3]), {
        ...params,
        selectedIndices: [0, 2, 3],
        sortBySize: true,
      });
      expect(result?.clusterIdx).toEqual(new Int32Array([1, -1, 0, 0]));
      expect(result?.clusterSizes).toEqual(new Uint32Array([2, 1]));
    });
  });
}

it("applies the cutoff minimum size to each selected component", () => {
  const result = computeClusters(chain([0, 1, 2, 3]), {
    selectedIndices: [0, 2, 3],
    rMax: 1.1,
    minClusterSize: 2,
  });
  expect(result?.clusterIdx).toEqual(new Int32Array([-1, -1, 0, 0]));
  expect(result?.clusterSizes).toEqual(new Uint32Array([2]));
});

it("connects selected neighbors across a periodic boundary", () => {
  const frame = chain([0.2, 5, 9.8]);
  frame.box = new Box(
    Cell.lengths(new Float64Array([10, 10, 10])),
    new Float64Array(3),
    [true, true, true],
  );
  const result = computeClusters(frame, { selectedIndices: [0, 2], rMax: 1 });
  expect(result?.clusterIdx).toEqual(new Int32Array([0, -1, 0]));
  expect(result?.clusterSizes).toEqual(new Uint32Array([2]));
});
