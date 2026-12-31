import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import {
  DISPLACEMENT_X,
  DISPLACEMENT_Y,
  DISPLACEMENT_Z,
  DisplacementVectorsModifier,
} from "../../src/modifiers/DisplacementVectorsModifier";
import { FileDataSource } from "../../src/pipeline/data_source";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import { createDefaultContext } from "../../src/pipeline/types";
import { Trajectory } from "../../src/system/trajectory";

type Point = [number, number, number];

function frameAt(points: Point[], ids?: bigint[]): Frame {
  const frame = new Frame();
  const atoms = new Block();
  if (ids) atoms.set("id", BigUint64Array.from(ids));
  atoms.set(
    "x",
    Float64Array.from(points, (p) => p[0]),
  );
  atoms.set(
    "y",
    Float64Array.from(points, (p) => p[1]),
  );
  atoms.set(
    "z",
    Float64Array.from(points, (p) => p[2]),
  );
  frame.set("atoms", atoms);
  return frame;
}

async function apply(input: Frame, trajectory?: Trajectory, index = 0) {
  const app = { system: { trajectory } } as MolvisApp;
  const mod = new DisplacementVectorsModifier();
  mod.setReferenceFrame(index);
  return mod.apply(input, createDefaultContext(input, app));
}

const columns = [DISPLACEMENT_X, DISPLACEMENT_Y, DISPLACEMENT_Z];

function expectVectors(frame: Frame, expected: Point[]) {
  const atoms = frame.get("atoms");
  expect(atoms.nRows).toBe(expected.length);
  columns.forEach((key, axis) => {
    const values = atoms.copy(key) as Float64Array;
    expected.forEach((point, row) => {
      expect(Math.abs(values[row] - point[axis])).toBeLessThanOrEqual(1e-8);
    });
  });
}

describe("DisplacementVectorsModifier", () => {
  test("a permutation alone leaves every vector zero, even for adjacent large IDs", async () => {
    const a = 9007199254740992n;
    const b = a + 1n;
    const reference = frameAt(
      [
        [1, 2, 3],
        [5, 6, 7],
      ],
      [a, b],
    );
    const current = frameAt(
      [
        [5, 6, 7],
        [1, 2, 3],
      ],
      [b, a],
    );
    const out = await apply(current, new Trajectory([reference]));
    expectVectors(out, [
      [0, 0, 0],
      [0, 0, 0],
    ]);
    expect([...(out.get("atoms").copy("id") as BigUint64Array)]).toEqual([
      b,
      a,
    ]);
  });

  test("loads an uncached reference and writes signed vectors in current row order", async () => {
    const reference = frameAt(
      [
        [1, 2, 3],
        [5, 6, 7],
      ],
      [10n, 20n],
    );
    const current = frameAt(
      [
        [6.25, 4, 10],
        [0, 3, 3],
      ],
      [20n, 10n],
    );
    current.get("atoms").set("element", ["C", "O"]);
    current.setMeta("step", 12);
    const extra = new Block();
    extra.set("temperature", new Float64Array([300]));
    current.set("thermo", extra);
    const trajectory = Trajectory.fromAsyncProvider({
      length: 2,
      get: async (index) => (index === 1 ? reference : current),
    });
    const out = await apply(current, trajectory, 1);
    expectVectors(out, [
      [1.25, -2, 3],
      [-1, 1, 0],
    ]);
    expect([...(out.get("atoms").copy("element") as string[])]).toEqual([
      "C",
      "O",
    ]);
    expect([...(out.get("atoms").copy("x") as Float64Array)]).toEqual([
      6.25, 0,
    ]);
    expect([
      ...(out.get("thermo").copy("temperature") as Float64Array),
    ]).toEqual([300]);
    expect(out.getMeta("step")).toBe(12);
    expect(trajectory.currentIndex).toBe(0);
    expect([...(reference.get("atoms").copy("x") as Float64Array)]).toEqual([
      1, 5,
    ]);
    expect([...(current.get("atoms").copy("id") as BigUint64Array)]).toEqual([
      20n,
      10n,
    ]);
    for (const key of columns) {
      expect(current.get("atoms").has(key)).toBe(false);
      expect(reference.get("atoms").has(key)).toBe(false);
    }
  });

  test("uses the tilted lattice vector and leaves the open axis unwrapped", async () => {
    const reference = frameAt(
      [
        [1, 1, 9],
        [2, 3, 4],
      ],
      [7n, 4n],
    );
    const current = frameAt(
      [
        [2, 3, 4],
        [5, 9, 1],
      ],
      [4n, 7n],
    );
    // b = (5, 10, 0). Atom 7's (4, 8, -8) crosses b, z is not periodic.
    current.box = new Box(
      Cell.matrix(new Float64Array([10, 5, 0, 0, 10, 0, 0, 0, 10])),
      new Float64Array(3),
      [true, true, false],
    );
    const out = await apply(current, new Trajectory([reference]));
    expectVectors(out, [
      [0, 0, 0],
      [-1, -2, -8],
    ]);
    expect(out.box?.pbc()).toEqual([true, true, false]);
  });

  test("uses row order when neither frame carries IDs and falls back to the reference box", async () => {
    const reference = frameAt([[9, 1, 9]]);
    reference.box = new Box(
      Cell.lengths(new Float64Array([10, 10, 10])),
      new Float64Array(3),
      [true, false, true],
    );
    const out = await apply(frameAt([[1, 9, 8]]), new Trajectory([reference]));
    expectVectors(out, [[2, 8, -1]]);
    expect(out.box).toBeUndefined();
  });

  test("reports missing and unreadable references without emitting vectors", async () => {
    const current = frameAt([[1, 2, 3]]);
    await expect(apply(current)).rejects.toThrow(
      /reference frame 0.*trajectory/i,
    );
    await expect(apply(current, new Trajectory([current]), 2)).rejects.toThrow(
      /reference frame 2/i,
    );
    const trajectory = Trajectory.fromAsyncProvider({
      length: 1,
      async get() {
        throw new Error("truncated dump");
      },
    });
    await expect(apply(current, trajectory)).rejects.toThrow(
      /reference frame 0.*truncated dump/i,
    );
    for (const key of columns)
      expect(current.get("atoms").has(key)).toBe(false);
  });

  test("rejects incomplete coordinates, count changes and ambiguous atom matches", async () => {
    const points: Point[] = [
      [1, 2, 3],
      [4, 5, 6],
    ];
    const current = frameAt(points, [1n, 2n]);
    const incomplete = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([1, 4]));
    atoms.set("id", new BigUint64Array([1n, 2n]));
    incomplete.set("atoms", atoms);
    for (const reference of [
      new Frame(),
      incomplete,
      frameAt([[1, Number.NaN, 3], points[1]], [1n, 2n]),
      frameAt([points[0]], [1n]),
      frameAt(points),
      frameAt(points, [1n, 3n]),
      frameAt(points, [1n, 1n]),
    ]) {
      await expect(apply(current, new Trajectory([reference]))).rejects.toThrow(
        /reference frame 0/i,
      );
    }
    for (const input of [frameAt(points), frameAt(points, [1n, 1n])]) {
      await expect(apply(input, new Trajectory([current]))).rejects.toThrow(
        /atom id/i,
      );
    }
  });
});

describe("DisplacementVectorsModifier with multiple sources", () => {
  function pair(x1: number, x2: number, ids = [1n, 2n]) {
    return frameAt(
      [
        [x1, 0, 0],
        [x2, 0, 0],
      ],
      ids,
    );
  }

  // For equal lengths the first file drives the playhead, but the last
  // enabled file supplying coordinates wins in composition.
  function compute(
    reference: () => Frame,
    firstEnabled = true,
    secondEnabled = true,
  ) {
    const trajectory = new Trajectory([pair(1, 5), pair(2, 6)]);
    const overlay = Trajectory.fromAsyncProvider({
      length: 2,
      get: async (index) => (index === 0 ? reference() : pair(21, 25)),
    });
    const first = new FileDataSource(trajectory);
    const second = new FileDataSource(overlay);
    first.enabled = firstEnabled;
    second.enabled = secondEnabled;
    const pipeline = new ModifierPipeline();
    pipeline.addSource(first);
    pipeline.addSource(second);
    pipeline.addModifier(new DisplacementVectorsModifier());
    const app = {
      system: { trajectory },
      modifierPipeline: pipeline,
    } as MolvisApp;
    return pipeline.compute(1, app);
  }

  test.each([
    true,
    false,
  ])("a pure permutation gives zero with the timeline source enabled = %s", async (enabled) => {
    const out = await compute(() => pair(25, 21, [2n, 1n]), enabled);
    expectVectors(out, [
      [0, 0, 0],
      [0, 0, 0],
    ]);
  });

  test("uses the overlaid reference for translations in current order", async () => {
    const out = await compute(() => pair(27, 20, [2n, 1n]));
    expectVectors(out, [
      [1, 0, 0],
      [-2, 0, 0],
    ]);
  });

  test("reports an unreadable reference only when its source is enabled", async () => {
    const unreadable = (): Frame => {
      throw new Error("truncated second file");
    };
    expectVectors(await compute(unreadable, true, false), [
      [1, 0, 0],
      [1, 0, 0],
    ]);
    await expect(compute(unreadable)).rejects.toThrow(
      /reference frame 0.*truncated second file/i,
    );
  });

  test("refuses incompatible IDs in the overlaid reference", async () => {
    await expect(compute(() => pair(21, 25, [1n, 3n]))).rejects.toThrow(
      /reference frame 0/i,
    );
  });

  test("broadcast sources cannot supply a missing reference index", async () => {
    const pipeline = new ModifierPipeline();
    const trajectory = new Trajectory([pair(1, 5)]);
    pipeline.addSource(new FileDataSource(trajectory));
    pipeline.addSource(new FileDataSource(new Trajectory([pair(21, 25)])));
    const modifier = new DisplacementVectorsModifier();
    modifier.setReferenceFrame(1);
    pipeline.addModifier(modifier);
    const app = {
      system: { trajectory },
      modifierPipeline: pipeline,
    } as MolvisApp;
    await expect(pipeline.compute(0, app)).rejects.toThrow(
      /reference frame 1/i,
    );
  });
});
