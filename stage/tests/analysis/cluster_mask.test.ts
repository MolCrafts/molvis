import { Block, Box, Cell, Frame, NDArray } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it, rstest } from "@rstest/core";
import {
  clusterColumnName,
  computeClusterMaskProperties,
  listClusterColumns,
  readClusterMask,
  summarizeClusterMask,
} from "../../src/analysis/cluster_mask";
import { ClusterModifier } from "../../src/modifiers/ClusterModifier";
import { createDefaultContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";
import "../setup_wasm";

function twoClusterFrame(): Frame {
  const atoms = new Block();
  atoms.set("x", new Float64Array([0, 1.0, 20, 21]));
  atoms.set("y", new Float64Array([0, 0, 0, 0]));
  atoms.set("z", new Float64Array([0, 0, 0, 0]));
  atoms.set("element", ["C", "C", "O", "O"]);
  const frame = new Frame();
  frame.set("atoms", atoms);
  frame.box = new Box(
    Cell.lengths(new Float64Array([40, 40, 40])),
    new Float64Array(3),
    [true, true, true],
  );
  return frame;
}

describe("cluster_mask", () => {
  it("clusterColumnName uses 1-based slots", () => {
    expect(clusterColumnName(1)).toBe("cluster_1");
    expect(clusterColumnName(3)).toBe("cluster_3");
  });

  it("summarizeClusterMask remaps ids and counts sizes", () => {
    const mask = new Int32Array([1, 1, -1, 0, 0, 0]);
    const s = summarizeClusterMask(mask);
    expect(s.numClusters).toBe(2);
    expect(s.clusterSizes[0] + s.clusterSizes[1]).toBe(5);
    expect([...s.clusterIdx].filter((v) => v < 0)).toHaveLength(1);
  });

  it("computeClusterMaskProperties returns COM near cluster means", () => {
    const frame = twoClusterFrame();
    const mask = new Int32Array([0, 0, 1, 1]);
    frame.get("atoms").set("cluster_1", mask);
    const props = computeClusterMaskProperties(frame, mask, {}, "cluster_1");
    expect(props).not.toBeNull();
    expect(props!.numClusters).toBe(2);
    expect(props!.centersOfMass[0]).toBeCloseTo(0.5, 5);
    expect(props!.centersOfMass[3]).toBeCloseTo(20.5, 5);
    expect(props!.radiiOfGyration[0]).toBeGreaterThan(0);
    expect(props!.column).toBe("cluster_1");
  });

  it.each([10, 1000])("batches minimum images for %i atoms", (n) => {
    const atoms = new Block();
    atoms.set(
      "x",
      Float64Array.from({ length: n }, (_, i) => i % 10),
    );
    atoms.set("y", new Float64Array(n));
    atoms.set("z", new Float64Array(n));
    const frame = new Frame();
    frame.set("atoms", atoms);
    frame.box = new Box(
      Cell.lengths(new Float64Array([10, 10, 10])),
      new Float64Array(3),
      [true, true, true],
    );
    const mask = Int32Array.from({ length: n }, (_, i) => Math.floor(i / 2));
    const delta = rstest.spyOn(Box.prototype, "delta");
    try {
      const props = computeClusterMaskProperties(frame, mask);
      expect(props?.numClusters).toBe(n / 2);
      expect(props?.centersOfMass.at(-3)).toBeCloseTo(8.5, 9);
      expect(delta).toHaveBeenCalledTimes(1);
    } finally {
      delta.mockRestore();
      frame.free();
    }
  });

  it.each([
    { kind: "orthorhombic", center: [-0.5, 10.5, 10.5], rg: 1.5 },
    { kind: "triclinic", center: [1, 10.5, 10.5], rg: Math.sqrt(1.5) },
    { kind: "partly periodic", center: [-0.5, 3, 10.5], rg: Math.sqrt(13.5) },
    { kind: "open", center: [7, 3, 3], rg: 6 },
  ])(
    "weights interleaved clusters in a $kind frame",
    ({ kind, center, rg }) => {
      const atoms = new Block();
      atoms.set("x", new Float64Array([1, 4, 100, 9, 6]));
      atoms.set("y", new Float64Array([9, 4, 100, 1, 4]));
      atoms.set("z", new Float64Array([9, 4, 100, 1, 4]));
      atoms.set("mass", new Float64Array([1, 1, 100, 3, 1]));
      const frame = new Frame();
      frame.set("atoms", atoms);
      if (kind !== "open") {
        const xy = kind === "triclinic" ? 2 : 0;
        frame.box = new Box(
          Cell.matrix(new Float64Array([10, xy, 0, 0, 10, 0, 0, 0, 10])),
          new Float64Array(3),
          [true, kind !== "partly periodic", true],
        );
      }
      try {
        const mask = new Int32Array([8, 2, -1, 8, 2]);
        const props = computeClusterMaskProperties(frame, mask)!;
        expect([...props.clusterIds]).toEqual([2, 8]);
        expect([...props.clusterMasses]).toEqual([2, 4]);
        for (const [i, value] of [5, 4, 4, ...center].entries()) {
          expect(props.centersOfMass[i]).toBeCloseTo(value, 9);
        }
        expect(props.radiiOfGyration[0]).toBeCloseTo(1, 9);
        expect(props.radiiOfGyration[1]).toBeCloseTo(rg, 9);
      } finally {
        frame.free();
      }
    },
  );

  it("uses the unwrapped geometric center only for zero total mass", () => {
    const frame = twoClusterFrame();
    try {
      frame.get("atoms").set("x", new Float64Array([39, 1, 20, 21]));
      const props = computeClusterMaskProperties(
        frame,
        new Int32Array([0, 0, 1, 1]),
        {
          masses: new Float64Array([0, 0, 1, 3]),
        },
      )!;
      expect(props.centersOfMass[0]).toBeCloseTo(40, 9);
      expect(props.centersOfMass[3]).toBeCloseTo(20.75, 9);
      expect(props.clusterMasses[0]).toBe(2);
      expect(props.radiiOfGyration[0]).toBe(0);
    } finally {
      frame.free();
    }
  });

  it("rejects a short mask and ignores entries beyond the atoms block", () => {
    const frame = twoClusterFrame();
    try {
      expect(computeClusterMaskProperties(frame, new Int32Array(3))).toBeNull();
      const mask = new Int32Array([-1, -1, -1, -1, 0]);
      expect(computeClusterMaskProperties(frame, mask)?.numClusters).toBe(0);
    } finally {
      frame.free();
    }
  });

  it("releases both array handles and the box copy if delta throws", () => {
    const frame = twoClusterFrame();
    const arrays = rstest.spyOn(NDArray.prototype, "free");
    const boxes = rstest.spyOn(Box.prototype, "free");
    const delta = rstest
      .spyOn(Box.prototype, "delta")
      .mockImplementation(() => {
        throw new Error("delta failed");
      });
    try {
      expect(() =>
        computeClusterMaskProperties(frame, new Int32Array(4)),
      ).toThrow("delta failed");
      expect(arrays).toHaveBeenCalledTimes(2);
      expect(boxes).toHaveBeenCalledTimes(1);
    } finally {
      delta.mockRestore();
      boxes.mockRestore();
      arrays.mockRestore();
      frame.free();
    }
  });

  it("ClusterModifier writes cluster_{slot}", () => {
    const frame = twoClusterFrame();
    const mod = new ClusterModifier("c1", 2);
    mod.setRMax(2.0);
    mod.setColorScene(false);
    const out = mod.apply(
      frame,
      createDefaultContext(frame, {} as MolecularObject),
    );
    expect(mod.columnName).toBe("cluster_2");
    const mask = out.get("atoms").view("cluster_2") as Int32Array;
    expect(mask).toBeTruthy();
    expect(mask!.length).toBe(4);
    const assigned = [...mask!].filter((c) => c >= 0);
    expect(assigned.length).toBe(4);
    expect(new Set(assigned).size).toBe(2);
  });

  it("listClusterColumns and readClusterMask prefer latest slot", () => {
    const frame = twoClusterFrame();
    const atoms = frame.get("atoms");
    atoms.set("cluster_1", new Int32Array([0, 0, 0, 0]));
    atoms.set("cluster_3", new Int32Array([1, 1, 1, 1]));
    expect(listClusterColumns(frame)).toEqual(["cluster_1", "cluster_3"]);
    const auto = readClusterMask(frame);
    expect(auto?.column).toBe("cluster_3");
    const explicit = readClusterMask(frame, "cluster_1");
    expect(explicit?.column).toBe("cluster_1");
    expect(explicit?.mask[0]).toBe(0);
  });
});
