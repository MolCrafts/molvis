import {
  Box,
  Cell,
  type ComplexColumn,
  Frame,
  readWireFrame,
  writeWireFrame,
} from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { loadTextTrajectory } from "../../src/io/reader";
import { AffineTransformationModifier } from "../../src/modifiers/AffineTransformationModifier";
import { BoundaryModifier } from "../../src/modifiers/BoundaryModifier";
import { ComputePropertyModifier } from "../../src/modifiers/ComputePropertyModifier";
import { FreezePropertyModifier } from "../../src/modifiers/FreezePropertyModifier";
import { SliceModifier } from "../../src/modifiers/SliceModifier";
import { SmoothTrajectoryModifier } from "../../src/modifiers/SmoothTrajectoryModifier";
import { UnwrapTrajectoriesModifier } from "../../src/modifiers/UnwrapTrajectoriesModifier";
import { FileDataSource } from "../../src/pipeline/data_source";
import { DrawBoxModifier } from "../../src/pipeline/draw_box";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import { createDefaultContext } from "../../src/pipeline/types";
import { Trajectory } from "../../src/system/trajectory";

function frame(x: number[], ids?: bigint[]): Frame {
  const f = new Frame();
  const atoms = f.createBlock("atoms");
  atoms.set("x", Float64Array.from(x));
  if (ids) atoms.set("id", BigUint64Array.from(ids));
  return f;
}

function context(input: Frame, trajectory?: Trajectory, index?: number) {
  return createDefaultContext(
    input,
    { system: { trajectory } } as MolvisApp,
    index,
  );
}

function x(frame: Frame) {
  return Array.from(frame.get("atoms").copy("x") as Float64Array);
}

describe("FreezePropertyModifier", () => {
  test("reference evaluation leaves Slice visibility on the displayed frame", async () => {
    const frames = [frame([9, 1]), frame([2, 6])];
    for (const [index, input] of frames.entries()) {
      input.get("atoms").set("y", Float64Array.of(index, index));
      input.get("atoms").set("z", new Float64Array(2));
    }
    const trajectory = new Trajectory(frames);
    const pipeline = new ModifierPipeline();
    const app = { system: { trajectory } } as MolvisApp;
    pipeline.addSource(new FileDataSource(trajectory));
    const slice = new SliceModifier();
    pipeline.addModifier(slice);
    const freeze = new FreezePropertyModifier();
    freeze.setColumn("y");
    pipeline.addModifier(freeze);

    const shown = await pipeline.compute(1, app);
    expect(shown.get("atoms").view("y")[0]).toBe(0);
    expect(x(shown)).toEqual([2, 6]);
    expect(slice.visibilityMask).toEqual([false, true]);
    expect(slice.bounds?.min[0]).toBe(2);
    expect(slice.bounds?.max[0]).toBe(6);
  });

  test("reference evaluation keeps Boundary warnings on the displayed frame", async () => {
    const bare = frame([1, 2]);
    const bonded = frame([3, 4]);
    bonded.box = new Box(
      Cell.lengths(Float64Array.of(10, 10, 10)),
      new Float64Array(3),
      [true, true, true],
    );
    bonded.createBlock("bonds").set("atomi", BigUint64Array.of(0n));
    bonded.get("bonds").set("atomj", BigUint64Array.of(1n));
    const trajectory = new Trajectory([bare, bonded]);
    const pipeline = new ModifierPipeline();
    const app = { system: { trajectory } } as MolvisApp;
    pipeline.addSource(new FileDataSource(trajectory));
    const boundary = new BoundaryModifier();
    pipeline.addModifier(boundary);
    const freeze = new FreezePropertyModifier();
    freeze.setColumn("x");
    pipeline.addModifier(freeze);

    expect(x(await pipeline.compute(1, app))).toEqual([1, 2]);
    const warning = boundary.skipReason;
    freeze.setReferenceFrame(1);
    expect(x(await pipeline.compute(0, app))).toEqual([3, 4]);
    expect([warning, boundary.skipReason]).toEqual([
      expect.stringContaining("bonds"),
      null,
    ]);
  });

  test("freezing a smoothed reference is independent of the first streamed frame", async () => {
    const results: number[] = [];
    for (const first of [0, 1]) {
      const trajectory = Trajectory.fromAsyncProvider({
        length: 2,
        async get(index) {
          const input = frame([index === 0 ? 1 : 5]);
          input.get("atoms").set("y", Float64Array.of(0));
          input.get("atoms").set("z", Float64Array.of(0));
          return input;
        },
      });
      const pipeline = new ModifierPipeline();
      const app = { system: { trajectory } } as MolvisApp;
      pipeline.addSource(new FileDataSource(trajectory));
      pipeline.addModifier(new SmoothTrajectoryModifier());
      const freeze = new FreezePropertyModifier();
      freeze.setColumn("x");
      pipeline.addModifier(freeze);
      await pipeline.compute(first, app);
      results.push(x(await pipeline.compute(1, app))[0]);
    }
    // The default smoothing window at frame 0 covers frames 0 and 1.
    expect(results).toEqual([3, 3]);
  });

  test("evaluating a reference does not draw or advance playback history", async () => {
    const frames = [frame([9]), frame([1])];
    for (const [index, input] of frames.entries()) {
      input.get("atoms").set("y", Float64Array.of(index));
      input.get("atoms").set("z", Float64Array.of(0));
    }
    const trajectory = new Trajectory(frames);
    const pipeline = new ModifierPipeline();
    let draws = 0;
    const app = {
      system: { trajectory },
      styleManager: { getShowBox: () => true },
      artist: { drawBox: () => draws++ },
    } as unknown as MolvisApp;
    pipeline.addSource(new FileDataSource(trajectory));
    pipeline.addModifier(
      new DrawBoxModifier("cell", {
        lengths: [10, 10, 10],
        tilts: [0, 0, 0],
        origin: [0, 0, 0],
        pbc: [true, true, true],
      }),
    );
    pipeline.addModifier(new UnwrapTrajectoriesModifier());
    const freeze = new FreezePropertyModifier();
    freeze.setColumn("y");
    freeze.setReferenceFrame(1);
    pipeline.addModifier(freeze);

    const first = await pipeline.compute(0, app);
    expect(first.get("atoms").view("y")[0]).toBe(1);
    expect(draws).toBe(1);
    // Playback must still unwrap from x=9 to x=11 across the cell boundary.
    const next = await pipeline.compute(1, app);
    expect(x(next)[0]).toBeCloseTo(11, 5);
  });

  for (const column of ["Compute", "x"]) {
    test(`freezes the upstream result for ${column} from the chosen frame`, async () => {
      const reference = frame([3, 7], [1n, 2n]);
      const current = frame([10, 20], [2n, 1n]);
      for (const input of [reference, current]) {
        const atoms = input.get("atoms");
        atoms.set("y", new Float64Array(2));
        atoms.set("z", new Float64Array(2));
        atoms.set("element", ["C", "C"]);
      }
      const trajectory = new Trajectory([reference, current]);
      const pipeline = new ModifierPipeline();
      const app = {
        system: { trajectory },
        modifierPipeline: pipeline,
      } as MolvisApp;
      pipeline.addSource(new FileDataSource(trajectory));
      if (column === "x") {
        const affine = new AffineTransformationModifier();
        affine.setTranslation([1, 0, 0]);
        pipeline.addModifier(affine);
      } else {
        const compute = new ComputePropertyModifier();
        compute.setExpression("x + 1");
        compute.setOutputColumn(column);
        pipeline.addModifier(compute);
      }
      const freeze = new FreezePropertyModifier();
      freeze.setColumn(column);
      pipeline.addModifier(freeze);

      const values = async (index: number) => {
        const out = await pipeline.compute(index, app);
        return Array.from(out.get("atoms").copy(column) as Float64Array);
      };
      expect(await values(0)).toEqual([4, 8]);
      expect(await values(1)).toEqual([8, 4]);
      freeze.setReferenceFrame(1);
      expect(await values(0)).toEqual([21, 11]);
      expect(x(reference)).toEqual([3, 7]);
      expect(x(current)).toEqual([10, 20]);
    });
  }

  test("keeps nulls distinct from zero and carries column metadata by id", async () => {
    const source = frame([1, 2, 3], [1n, 2n, 3n]);
    const atoms = source.get("atoms");
    atoms.set("score", Float64Array.of(0, 0, 1.5));
    atoms.set("neighbor", BigUint64Array.of(2n, 3n, 1n));
    const wire = JSON.parse(
      new TextDecoder().decode(writeWireFrame(source, "json")),
    );
    wire.blocks.atoms.columns.psi = {
      dtype: "c64",
      shape: [3],
      data: Array.from(new Uint8Array(6 * Float32Array.BYTES_PER_ELEMENT)),
    };
    wire.blocks.atoms.validity = {
      score: [true, false, true],
      psi: [false, true, true],
    };
    wire.blocks.atoms.precision = { score: 0.01 };
    wire.blocks.atoms.targets = { neighbor: "atoms" };
    const reference = readWireFrame(JSON.stringify(wire), "json");
    const original = reference.get("atoms");
    expect(original.validity("score")).toEqual(Uint8Array.of(1, 0, 1));
    expect(original.validity("psi")).toEqual(Uint8Array.of(0, 1, 1));
    expect(original.precision("score")).toBe(0.01);
    expect(original.target("neighbor")).toBe("atoms");
    const current = frame([4, 5], [2n, 1n]);
    const ctx = context(current, new Trajectory([reference]));
    const mod = new FreezePropertyModifier();
    mod.setColumn("score");
    const scores = await mod.apply(current, ctx);
    mod.setColumn("neighbor");
    const neighbors = await mod.apply(current, ctx);
    mod.setColumn("psi");
    const complex = await mod.apply(current, ctx);
    expect({
      validity: scores.get("atoms").validity("score"),
      complexValidity: complex.get("atoms").validity("psi"),
      precision: scores.get("atoms").precision("score"),
      target: neighbors.get("atoms").target("neighbor"),
    }).toEqual({
      validity: Uint8Array.of(0, 1),
      complexValidity: Uint8Array.of(1, 0),
      precision: 0.01,
      target: "atoms",
    });
  });

  test("standalone calls keep the snapshot by row, even after a count error", async () => {
    const reference = frame([1, 2]);
    const current = frame([9, 8]);
    const mod = new FreezePropertyModifier();
    expect(await mod.apply(reference, context(reference))).toBe(reference);
    mod.setColumn(" x ");
    expect(x(await mod.apply(reference, context(reference)))).toEqual([1, 2]);
    mod.fromProjectParams({ column: null });
    expect(mod.toProjectParams()).toEqual({ column: "x" });
    reference.get("atoms").set("x", Float64Array.of(5, 6));
    for (const values of [[3, 4, 5], []]) {
      const other = frame(values);
      await expect(mod.apply(other, context(other))).rejects.toThrow(
        new RegExp(`2 atoms.*${values.length} atoms`),
      );
    }
    expect(x(await mod.apply(current, context(current)))).toEqual([1, 2]);
    mod.clearFreeze();
    expect(x(await mod.apply(current, context(current)))).toEqual([9, 8]);
  });

  test("reads an uncached reference, keeps the playhead, and refreshes on changes", async () => {
    const reference = frame([20, 10], [2n, 1n]);
    const current = frame([7, 8], [1n, 2n]);
    const reads: number[] = [];
    const trajectory = Trajectory.fromAsyncProvider({
      length: 2,
      async get(index) {
        reads.push(index);
        return index === 1 ? reference : current;
      },
    });
    const mod = new FreezePropertyModifier();
    mod.setColumn("x");
    const key = mod.getCacheKey();
    mod.setReferenceFrame(1);
    expect(mod.referenceFrame).toBe(1);
    const restored = new FreezePropertyModifier();
    restored.fromProjectParams(mod.toProjectParams());
    expect(restored.column).toBe("x");
    expect(restored.referenceFrame).toBe(1);
    expect(mod.getCacheKey()).not.toBe(key);
    const ctx = context(current, trajectory, 0);
    expect(x(await mod.apply(current, ctx))).toEqual([10, 20]);
    expect(trajectory.currentIndex).toBe(0);
    expect(reads).toEqual([1]);
    reference.get("atoms").set("x", Float64Array.of(30, 40));
    expect(x(await mod.apply(current, ctx))).toEqual([10, 20]);
    mod.clearFreeze();
    expect(x(await mod.apply(current, ctx))).toEqual([40, 30]);
    mod.setReferenceFrame(0);
    expect(x(await mod.apply(current, ctx))).toEqual([7, 8]);
    const replacement = new Trajectory([reference]);
    expect(x(await mod.apply(current, context(current, replacement)))).toEqual([
      40, 30,
    ]);
  });

  test("reader failures surface and a subsequent apply can retry", async () => {
    const current = frame([9]);
    let reads = 0;
    const trajectory = Trajectory.fromAsyncProvider({
      length: 1,
      async get() {
        if (++reads === 1) throw new Error("read failed");
        return frame([3]);
      },
    });
    const mod = new FreezePropertyModifier();
    mod.setColumn("x");
    const ctx = context(current, trajectory);
    await expect(mod.apply(current, ctx)).rejects.toThrow("read failed");
    expect(x(await mod.apply(current, ctx))).toEqual([3]);
  });

  test("keeps atom subsets, exact u64 ids and the current frame's other data", async () => {
    const id = 1n << 60n;
    const reference = frame([1, 2, 3], [id, id + 1n, 0n]);
    reference.get("atoms").set("flags", Uint32Array.of(1, 4294967295, 3));
    const current = frame([8, 9], [0n, id + 1n]);
    current.createBlock("bonds").set("atomi", BigUint64Array.of(0n));
    current.createBlock("grid").set("density", Float64Array.of(2));
    current.box = new Box(
      Cell.lengths(Float64Array.of(10, 20, 30)),
      new Float64Array(3),
      [true, false, true],
    );
    current.setMeta("step", 99n);
    current.setMeta("labels", { run: "sample" });
    const mod = new FreezePropertyModifier();
    mod.setColumn("flags");
    const ctx = context(current, new Trajectory([reference, current]), 1);
    const out = await mod.apply(current, ctx);
    expect(out.get("atoms").dtype("flags")).toBe("u32");
    expect(Array.from(out.get("atoms").copy("flags") as Uint32Array)).toEqual([
      3, 4294967295,
    ]);
    expect(current.get("atoms").has("flags")).toBe(false);
    expect(x(out)).toEqual([8, 9]);
    expect(out.get("atoms").copy("id")).toEqual(
      current.get("atoms").copy("id"),
    );
    expect(out.getMeta("step")).toBe(99n);
    expect(out.getMeta("labels")).toEqual({ run: "sample" });
    expect(out.box?.pbc()).toEqual([true, false, true]);
    expect(out.get("grid").copy("density")).toEqual(
      current.get("grid").copy("density"),
    );
    expect(out.get("bonds").copy("atomi")).toEqual(
      current.get("bonds").copy("atomi"),
    );
  });

  test("remaps every settable storage width and all components of a row", async () => {
    const reference = frame([1, 2], [100n, 10n]);
    const current = frame([3, 4], [10n, 100n]);
    const columns = {
      tiny: Int8Array.of(-128, 127),
      small: Int16Array.of(-32768, 32767),
      signed: Int32Array.of(-2147483648, 2147483647),
      large: BigInt64Array.of(-(1n << 63n), 1n),
      byte: Uint8Array.of(0, 255),
      short: Uint16Array.of(0, 65535),
      word: Uint32Array.of(0, 4294967295),
      wide: BigUint64Array.of(0n, (1n << 64n) - 1n),
      enabled: [true, false],
      label: ["C", "O"],
    };
    const atoms = reference.get("atoms");
    const mod = new FreezePropertyModifier();
    const ctx = context(current, new Trajectory([reference, current]), 1);
    for (const [key, data] of Object.entries(columns)) {
      atoms.set(key, data);
      mod.setColumn(key);
      const out = await mod.apply(current, ctx);
      const result = out.get("atoms");
      expect(result.dtype(key)).toBe(atoms.dtype(key));
      expect([...(result.copy(key) as typeof data)]).toEqual(
        [...data].reverse(),
      );
    }
    atoms.set("velocity", Float64Array.of(1, 2, 3, 4, 5, 6), [2, 3]);
    mod.setColumn("velocity");
    const out = await mod.apply(current, ctx);
    expect(out.get("atoms").shape("velocity")).toEqual([2, 3]);
    expect(
      Array.from(out.get("atoms").copy("velocity") as Float64Array),
    ).toEqual([4, 5, 6, 1, 2, 3]);
  });

  test("reports duplicate and absent ids, missing property and invalid references", async () => {
    const current = frame([1, 2], [5n, 7n]);
    const duplicate = frame([3, 4], [7n, 7n]);
    const mod = new FreezePropertyModifier();
    mod.setColumn("x");
    const ctx = context(current, new Trajectory([current]));
    await expect(
      mod.apply(current, context(current, new Trajectory([duplicate]))),
    ).rejects.toThrow(/duplicate atom id 7.*reference/);
    await expect(mod.apply(duplicate, ctx)).rejects.toThrow(
      /duplicate atom id 7.*current/,
    );
    await expect(mod.apply(frame([2, 3], [5n, 99n]), ctx)).rejects.toThrow(
      /atom id 99.*reference/,
    );
    mod.setColumn("absent");
    await expect(mod.apply(current, ctx)).rejects.toThrow(
      /column "absent".*reference frame 0/,
    );
    for (const index of [-1, 0.5, 1, Number.NaN]) {
      mod.setReferenceFrame(index);
      await expect(mod.apply(current, ctx)).rejects.toThrow(
        /reference frame.*out of range/,
      );
    }
  });
});

test("freezes LAMMPS x by id from frame 0 when frame 1 is shown first", async () => {
  const dump = `ITEM: TIMESTEP
0
ITEM: NUMBER OF ATOMS
2
ITEM: BOX BOUNDS pp pp pp
0 10
0 10
0 10
ITEM: ATOMS id type x y z
42 1 1.25 2 3
7 2 4.75 5 6
ITEM: TIMESTEP
100
ITEM: NUMBER OF ATOMS
2
ITEM: BOX BOUNDS pp pp pp
0 10
0 10
0 10
ITEM: ATOMS id type x y z
7 2 6.5 7 8
42 1 8.5 9 0
`;
  const { trajectory, dispose } = loadTextTrajectory(
    dump,
    "shuffled.lammpstrj",
    "lammps-dump",
  );
  try {
    const current = await trajectory.frame(1);
    const app = { system: { trajectory } } as MolvisApp;
    const mod = new FreezePropertyModifier();
    mod.setColumn("x");
    const out = await mod.apply(current, createDefaultContext(current, app, 1));
    expect(Array.from(out.get("atoms").copy("id") as BigUint64Array)).toEqual([
      7n,
      42n,
    ]);
    expect(Array.from(out.get("atoms").copy("x") as Float64Array)).toEqual([
      4.75, 1.25,
    ]);
    expect(Array.from(current.get("atoms").copy("x") as Float64Array)).toEqual([
      6.5, 8.5,
    ]);
  } finally {
    dispose();
  }
});

test("complex properties keep both components and their native width", async () => {
  for (const dtype of ["c64", "c128"]) {
    const values =
      dtype === "c64"
        ? Float32Array.of(1, 2, 3, 4)
        : Float64Array.of(1, 2, 3, 4);
    const reference = readWireFrame(
      JSON.stringify({
        blocks: {
          atoms: {
            shape: [2],
            columns: {
              psi: {
                dtype,
                shape: [2],
                data: Array.from(new Uint8Array(values.buffer)),
              },
            },
          },
        },
        meta: {},
      }),
      "json",
    );
    reference.get("atoms").set("id", BigUint64Array.of(1n, 2n));
    const current = frame([8, 9], [2n, 1n]);
    const mod = new FreezePropertyModifier();
    mod.setColumn("psi");
    const out = await mod.apply(
      current,
      context(current, new Trajectory([reference])),
    );
    const psi = out.get("atoms").copy("psi") as ComplexColumn;
    expect(psi.dtype).toBe(dtype);
    expect(Array.from(psi.real)).toEqual([3, 1]);
    expect(Array.from(psi.imag)).toEqual([4, 2]);
    expect(x(out)).toEqual([8, 9]);
  }
});
