import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { toDomainUint } from "@molcrafts/molvis-core";
import {
  compatibleAugmentLengths,
  composeSources,
  extendFrames,
} from "../../src/pipeline/data_source";
import { Trajectory } from "../../src/system/trajectory";

function atoms(elements: string[], x0 = 0): Frame {
  const frame = new Frame();
  const block = new Block();
  block.set("x", new Float64Array(elements.map((_, i) => x0 + i)));
  block.set("y", new Float64Array(elements.length));
  block.set("z", new Float64Array(elements.length));
  block.set("element", elements);
  frame.set("atoms", block);
  return frame;
}

function setAtomF(frame: Frame, key: string, values: number[]): void {
  if (!frame.has("atoms")) throw new Error("missing atoms block");
  const block = frame.get("atoms");
  block.set(key, Float64Array.from(values));
}

function setAtomStr(frame: Frame, key: string, values: string[]): void {
  if (!frame.has("atoms")) throw new Error("missing atoms block");
  const block = frame.get("atoms");
  block.set(key, values);
}

function setAtomU32(frame: Frame, key: string, values: number[]): void {
  if (!frame.has("atoms")) throw new Error("missing atoms block");
  const block = frame.get("atoms");
  block.set(key, toDomainUint(values));
}

function bonds(pairs: Array<[number, number]>): Frame {
  const frame = new Frame();
  const block = new Block();
  block.set("atomi", toDomainUint(pairs.map((p) => p[0])));
  block.set("atomj", toDomainUint(pairs.map((p) => p[1])));
  block.set("bond_type", toDomainUint(new Uint32Array(pairs.length).fill(1)));
  block.set("bond_number", toDomainUint(new Uint32Array(pairs.length).fill(1)));
  frame.set("bonds", block);
  return frame;
}

describe("composeSources single source", () => {
  it("preserves column shapes, widths, booleans and metadata through projection", async () => {
    const frame = atoms(["C", "O"]);
    const block = frame.get("atoms");
    block.set("velocity", Float64Array.of(1, 2, 3, 4, 5, 6), [2, 3]);
    block.set("flags", Uint32Array.of(7, 8));
    block.set("occupied", [true, false]);
    frame.setMeta("step", 123n);
    frame.setMeta("labels", { run: "test" });
    const out = await composeSources(
      [
        {
          id: "source",
          trajectory: new Trajectory([frame]),
          contributedBlocks: ["atoms"],
        },
      ],
      0,
    );
    expect(out.get("atoms").shape("velocity")).toEqual([2, 3]);
    expect(
      Array.from(out.get("atoms").copy("velocity") as Float64Array),
    ).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Array.from(out.get("atoms").copy("flags") as Uint32Array)).toEqual([
      7, 8,
    ]);
    expect(Array.from(out.get("atoms").copy("occupied") as boolean[])).toEqual([
      true,
      false,
    ]);
    expect(out.getMeta("step")).toBe(123n);
    expect(out.getMeta("labels")).toEqual({ run: "test" });
  });

  it("returns the provider frame handle when no contributed-block filter applies", async () => {
    const frame = atoms(["C", "O"]);
    const out = await composeSources(
      [{ id: "only", trajectory: new Trajectory([frame]) }],
      0,
    );
    expect(out).toBe(frame);
  });

  it("projects a copy when a contributed-block filter applies", async () => {
    const frame = atoms(["C", "O"]);
    frame.set("bonds", bonds([[0, 1]]).get("bonds"));
    const out = await composeSources(
      [
        {
          id: "only",
          trajectory: new Trajectory([frame]),
          contributedBlocks: ["atoms"],
        },
      ],
      0,
    );
    expect(out).not.toBe(frame);
    expect(out.get("atoms").nRows).toBe(2);
    expect(out.has("bonds")).toBe(false);
    expect(frame.get("bonds").nRows).toBe(1);
  });
});

describe("composeSources augment", () => {
  it("reorders trajectory-only shaped properties with the coordinates", async () => {
    const topo = atoms(["C", "O"]);
    setAtomU32(topo, "id", [402, 401]);
    const coords = atoms(["X", "X"]);
    setAtomU32(coords, "id", [401, 402]);
    coords.get("atoms").set("charge", Float64Array.of(0.1, 0.2));
    coords
      .get("atoms")
      .set("velocity", Float64Array.of(1, 2, 3, 4, 5, 6), [2, 3]);
    coords.get("atoms").set("occupied", [true, false]);
    const out = await composeSources(
      [
        { id: "topo", trajectory: new Trajectory([topo]) },
        { id: "traj", trajectory: new Trajectory([coords, coords]) },
      ],
      0,
    );
    expect(Array.from(out.get("atoms").copy("charge") as Float64Array)).toEqual(
      [0.2, 0.1],
    );
    expect(
      Array.from(out.get("atoms").copy("velocity") as Float64Array),
    ).toEqual([4, 5, 6, 1, 2, 3]);
    expect(out.get("atoms").shape("velocity")).toEqual([2, 3]);
    expect(Array.from(out.get("atoms").copy("occupied") as boolean[])).toEqual([
      false,
      true,
    ]);
  });

  it("prefers time-varying metadata and retains topology-only metadata", async () => {
    const topo = atoms(["C"]);
    topo.setMeta("step", 0n);
    topo.setMeta("label", "structure");
    const coords = atoms(["C"]);
    coords.setMeta("step", 50n);
    const topology = { id: "topo", trajectory: new Trajectory([topo]) };
    const trajectory = {
      id: "traj",
      trajectory: new Trajectory([coords, coords]),
    };
    for (const sources of [
      [topology, trajectory],
      [trajectory, topology],
    ]) {
      const out = await composeSources(sources, 0);
      expect(out.getMeta("step")).toBe(50n);
      expect(out.getMeta("label")).toBe("structure");
    }
  });
  it("preserves volumetric block shapes through source projection", async () => {
    const frame = atoms(["C"]);
    const grid = new Block();
    grid.set("density", new Float64Array(24));
    grid.setShape([2, 3, 4]);
    frame.set("grid", grid);

    const out = await composeSources(
      [{ id: "volume", trajectory: new Trajectory([frame]) }],
      0,
    );

    expect(out.get("grid").structuralShape).toEqual([2, 3, 4]);
  });

  it("broadcasts length-1 sources and unions blocks", async () => {
    const traj = new Trajectory([atoms(["C", "O"], 0), atoms(["C", "O"], 10)]);
    const topo = new Trajectory([bonds([[0, 1]])]);

    const out = await composeSources(
      [
        { id: "traj", trajectory: traj },
        { id: "topo", trajectory: topo },
      ],
      1,
    );

    expect(
      Array.from((out.get("atoms").copy("x") as Float64Array) ?? []),
    ).toEqual([10, 11]);
    expect(out.get("bonds").nRows).toBe(1);
  });

  it("merges same-name atom blocks by column with later sources winning duplicates", async () => {
    const base = atoms(["C"], 0);
    setAtomF(base, "charge", [-0.2]);
    const overlay = atoms(["O"], 9);
    setAtomF(overlay, "mass", [16]);

    const out = await composeSources(
      [
        { id: "base", trajectory: new Trajectory([base]) },
        { id: "overlay", trajectory: new Trajectory([overlay]) },
      ],
      0,
    );

    const atomsBlock = out.has("atoms") ? out.get("atoms") : undefined;
    expect(Array.from((atomsBlock?.copy("x") as Float64Array) ?? [])).toEqual([
      9,
    ]);
    expect([...((atomsBlock?.copy("element") ?? []) as string[])]).toEqual([
      "O",
    ]);
    expect(
      Array.from((atomsBlock?.copy("charge") as Float64Array) ?? []),
    ).toEqual([-0.2]);
    expect(
      Array.from((atomsBlock?.copy("mass") as Float64Array) ?? []),
    ).toEqual([16]);
  });

  it("rejects augment sources with incompatible atom counts", async () => {
    await expect(
      composeSources(
        [
          { id: "a", trajectory: new Trajectory([atoms(["C"])]) },
          { id: "b", trajectory: new Trajectory([atoms(["C", "O"])]) },
        ],
        0,
      ),
    ).rejects.toThrow(/atom count/);
  });

  it("takes coords from the trajectory and identity from the structure in either order", async () => {
    const traj = new Trajectory([atoms(["C", "O"], 0), atoms(["C", "O"], 10)]);
    const topo = atoms(["N", "H"], 0);
    topo.set("bonds", bonds([[0, 1]]).get("bonds"));
    const topology = new Trajectory([topo]);

    const expectComposed = async (
      sources: Parameters<typeof composeSources>[0],
    ) => {
      const out = await composeSources(sources, 1);
      expect(
        Array.from((out.get("atoms").copy("x") as Float64Array) ?? []),
      ).toEqual([10, 11]);
      expect([...(out.get("atoms").copy("element") as string[])]).toEqual([
        "N",
        "H",
      ]);
      expect(out.get("bonds").nRows).toBe(1);
    };

    await expectComposed([
      { id: "topo", trajectory: topology },
      { id: "traj", trajectory: traj },
    ]);
    await expectComposed([
      { id: "traj", trajectory: traj },
      { id: "topo", trajectory: topology },
    ]);
  });

  it("takes the per-frame image flags from the trajectory, aligned by id", async () => {
    const topo = atoms(["C", "O"]);
    setAtomU32(topo, "id", [2, 1]);
    topo.get("atoms").set("ix", Int32Array.of(0, 0));
    const coords = atoms(["X", "X"]);
    setAtomU32(coords, "id", [1, 2]);
    coords.get("atoms").set("ix", Int32Array.of(-1, 3));
    const out = await composeSources(
      [
        { id: "topo", trajectory: new Trajectory([topo]) },
        { id: "traj", trajectory: new Trajectory([coords, coords]) },
      ],
      0,
    );
    expect(Array.from(out.get("atoms").copy("ix") as Int32Array)).toEqual([
      3, -1,
    ]);
  });

  it("composes a concatenated structure whose columns carry null masks", async () => {
    // Two structures side by side: `charge` exists only on the first, so the
    // joined column marks the second atom null. A trajectory then supplies
    // the coordinates.
    const first = atoms(["C"]);
    setAtomF(first, "charge", [0.5]);
    const structure = Frame.concat([first, atoms(["O"])]);
    const coords = atoms(["X", "X"], 10);
    const out = await composeSources(
      [
        { id: "structure", trajectory: new Trajectory([structure]) },
        { id: "traj", trajectory: new Trajectory([coords, coords]) },
      ],
      0,
    );
    const block = out.get("atoms");
    expect(Array.from(block.copy("x") as Float64Array)).toEqual([10, 11]);
    expect([...(block.copy("element") as string[])]).toEqual(["C", "O"]);
    expect(Array.from(block.validity("charge") ?? [])).toEqual([1, 0]);
  });

  it("scatters DCD coords onto LAMMPS data rows by atom id, not file order", async () => {
    // data file order: ids 3,1,2 — bonds index *rows*. DCD is id order 1,2,3.
    const topo = atoms(["C", "N", "O"], 0);
    setAtomU32(topo, "id", [3, 1, 2]);
    topo.set("bonds", bonds([[0, 1]]).get("bonds"));
    const topology = new Trajectory([topo]);

    const frame0 = atoms(["X", "X", "X"], 0);
    setAtomU32(frame0, "id", [1, 2, 3]);
    setAtomF(frame0, "x", [10, 20, 30]);
    const frame1 = atoms(["X", "X", "X"], 0);
    setAtomU32(frame1, "id", [1, 2, 3]);
    setAtomF(frame1, "x", [11, 21, 31]);
    const traj = new Trajectory([frame0, frame1]);

    const expectComposed = async (
      sources: Parameters<typeof composeSources>[0],
    ) => {
      const out = await composeSources(sources, 1);
      expect(
        Array.from(
          (out.get("atoms").copy("id") as BigUint64Array) ?? [],
          Number,
        ),
      ).toEqual([3, 1, 2]);
      expect(
        Array.from((out.get("atoms").copy("x") as Float64Array) ?? []),
      ).toEqual([31, 11, 21]);
      expect([...(out.get("atoms").copy("element") as string[])]).toEqual([
        "C",
        "N",
        "O",
      ]);
      expect(
        Array.from(
          (out.get("bonds").copy("atomi") as BigUint64Array) ?? [],
          Number,
        ),
      ).toEqual([0]);
      expect(
        Array.from(
          (out.get("bonds").copy("atomj") as BigUint64Array) ?? [],
          Number,
        ),
      ).toEqual([1]);
    };

    await expectComposed([
      { id: "topo", trajectory: topology },
      { id: "traj", trajectory: traj },
    ]);
    await expectComposed([
      { id: "traj", trajectory: traj },
      { id: "topo", trajectory: topology },
    ]);
  });

  it.each(["topology", "trajectory"])(
    "realigns when %s IDs change only in the middle",
    async (changedSource) => {
      for (const reordered of [false, true]) {
        const topo = atoms(["C", "N", "O", "H"]);
        const coords = atoms(["X", "X", "X", "X"]);
        setAtomU32(
          topo,
          "id",
          reordered && changedSource === "topology"
            ? [101, 103, 102, 104]
            : [101, 102, 103, 104],
        );
        setAtomU32(
          coords,
          "id",
          reordered && changedSource === "trajectory"
            ? [101, 103, 102, 104]
            : [101, 102, 103, 104],
        );
        setAtomF(coords, "x", [10, 20, 30, 40]);
        const out = await composeSources(
          [
            { id: "topo", trajectory: new Trajectory([topo]) },
            { id: "traj", trajectory: new Trajectory([coords, coords]) },
          ],
          0,
        );
        expect(Array.from(out.get("atoms").copy("x") as Float64Array)).toEqual(
          reordered ? [10, 30, 20, 40] : [10, 20, 30, 40],
        );
      }
    },
  );

  it("realigns when explicit trajectory IDs replace inferred ID order", async () => {
    const topo = atoms(["C", "N", "O", "H"]);
    setAtomU32(topo, "id", [201, 203, 202, 204]);
    const topology = new Trajectory([topo]);
    for (const explicitIds of [false, true]) {
      const coords = atoms(["X", "X", "X", "X"]);
      if (explicitIds) setAtomU32(coords, "id", [201, 203, 202, 204]);
      setAtomF(coords, "x", [10, 20, 30, 40]);
      const out = await composeSources(
        [
          { id: "topo", trajectory: topology },
          { id: "traj", trajectory: new Trajectory([coords, coords]) },
        ],
        0,
      );
      expect(Array.from(out.get("atoms").copy("x") as Float64Array)).toEqual(
        explicitIds ? [10, 20, 30, 40] : [10, 30, 20, 40],
      );
    }
  });

  it.each([
    {
      source: "topology",
      ids: [301, 302, 302, 304],
      error: /duplicate id/,
    },
    {
      source: "trajectory",
      ids: [301, 302, 302, 304],
      error: /not a permutation/,
    },
    {
      source: "trajectory",
      ids: [301, 302, 999, 304],
      error: /missing from the reference/,
    },
  ])(
    "validates changed $source IDs on every composition",
    async ({ source, ids, error }) => {
      const topo = atoms(["C", "N", "O", "H"]);
      const coords = atoms(["X", "X", "X", "X"]);
      setAtomU32(topo, "id", [301, 302, 303, 304]);
      setAtomU32(coords, "id", [301, 302, 303, 304]);
      const sources = [
        { id: "topo", trajectory: new Trajectory([topo]) },
        { id: "traj", trajectory: new Trajectory([coords, coords]) },
      ];
      await composeSources(sources, 0);
      setAtomU32(source === "topology" ? topo : coords, "id", ids);
      await expect(composeSources(sources, 0)).rejects.toThrow(error);
    },
  );

  it("rejects unequal multi-frame source lengths", async () => {
    await expect(
      composeSources(
        [
          { id: "a", trajectory: new Trajectory([atoms(["C"]), atoms(["C"])]) },
          {
            id: "b",
            trajectory: new Trajectory([
              atoms(["C"]),
              atoms(["C"]),
              atoms(["C"]),
            ]),
          },
        ],
        0,
      ),
    ).rejects.toThrow(/timeline/);
  });
});

describe("compatibleAugmentLengths", () => {
  it("lets a trajectory stack onto a length-1 structure and the reverse", () => {
    expect(compatibleAugmentLengths(1, 3001)).toBe(true);
    expect(compatibleAugmentLengths(3001, 1)).toBe(true);
    expect(compatibleAugmentLengths(undefined, 3001)).toBe(true);
    expect(compatibleAugmentLengths(3001, 3001)).toBe(true);
    expect(compatibleAugmentLengths(3001, 100)).toBe(false);
  });
});

describe("loader-time extend", () => {
  it("concatenates shaped columns and new dtypes while retaining metadata", () => {
    const first = atoms(["C"]);
    const second = atoms(["O"]);
    first.get("atoms").set("velocity", Float64Array.of(1, 2, 3), [1, 3]);
    second.get("atoms").set("velocity", Float64Array.of(4, 5, 6), [1, 3]);
    first.get("atoms").set("flags", Uint32Array.of(7));
    second.get("atoms").set("flags", Uint32Array.of(8));
    first.get("atoms").set("occupied", [true]);
    first.setMeta("step", 12n);
    second.setMeta("step", 13n);
    second.setMeta("label", "second");
    const out = extendFrames([first, second]);
    expect(out.get("atoms").shape("velocity")).toEqual([2, 3]);
    expect(
      Array.from(out.get("atoms").copy("velocity") as Float64Array),
    ).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Array.from(out.get("atoms").copy("flags") as Uint32Array)).toEqual([
      7, 8,
    ]);
    expect(Array.from(out.get("atoms").copy("occupied") as boolean[])).toEqual([
      true,
      false,
    ]);
    expect(out.getMeta("step")).toBe(12n);
    expect(out.getMeta("label")).toBe("second");
  });

  it("rejects incompatible per-row column shapes", () => {
    const first = atoms(["C"]);
    const second = atoms(["O"]);
    first.get("atoms").set("vector", Float64Array.of(1, 2, 3), [1, 3]);
    second.get("atoms").set("vector", Float64Array.of(4, 5), [1, 2]);
    expect(() => extendFrames([first, second])).toThrow(/shape/);
  });
  it("concatenates atoms, offsets bonds, and writes source_id", () => {
    const a = atoms(["C", "O"], 0);
    a.set("bonds", bonds([[0, 1]]).get("bonds"));
    const b = atoms(["H"], 5);
    setAtomStr(b, "resname", ["LIG"]);
    b.set("bonds", bonds([[0, 0]]).get("bonds"));

    const out = extendFrames([a, b]);
    const atomsBlock = out.has("atoms") ? out.get("atoms") : undefined;
    const bondsBlock = out.has("bonds") ? out.get("bonds") : undefined;

    expect(atomsBlock?.nRows).toBe(3);
    expect(
      Array.from((atomsBlock?.copy("source_id") as Int32Array) ?? []),
    ).toEqual([0, 0, 1]);
    expect(
      Array.from((bondsBlock?.copy("atomi") as BigUint64Array) ?? [], Number),
    ).toEqual([0, 2]);
    expect(
      Array.from((bondsBlock?.copy("atomj") as BigUint64Array) ?? [], Number),
    ).toEqual([1, 2]);
    expect([...((atomsBlock?.copy("resname") ?? []) as string[])]).toEqual([
      "",
      "",
      "LIG",
    ]);
  });

  it("copies source WASM handles instead of consuming them", async () => {
    const a = atoms(["C"], 0);
    a.box = new Box(
      Cell.lengths(new Float64Array([10, 10, 10])),
      new Float64Array(3),
      [true, true, true],
    );
    const b = atoms(["O"], 5);

    const projected = await composeSources(
      [{ id: "a", trajectory: new Trajectory([a]) }],
      0,
    );
    const extended = extendFrames([a, b]);

    expect(a.get("atoms").nRows).toBe(1);
    expect(projected.get("atoms").nRows).toBe(1);
    expect(extended.get("atoms").nRows).toBe(2);

    const sourceBox = a.box;
    const projectedBox = projected.box;
    const extendedBox = extended.box;
    try {
      expect(sourceBox?.volume()).toBe(1000);
      expect(projectedBox?.volume()).toBe(1000);
      expect(extendedBox?.volume()).toBe(1000);
    } finally {
      sourceBox?.free();
      projectedBox?.free();
      extendedBox?.free();
    }
  });
});

it("extend preserves extra bond columns while rebasing endpoints", () => {
  const first = atoms(["C", "H"]);
  const second = atoms(["O", "H"]);
  first.set("bonds", bonds([[0, 1]]).get("bonds"));
  second.set("bonds", bonds([[0, 1]]).get("bonds"));
  first.get("bonds").set("flags", [true]);
  first.get("bonds").set("vector", new Int16Array([1, 2]), [1, 2]);
  second.get("bonds").set("vector", new Int16Array([3, 4]), [1, 2]);
  const extended = extendFrames([first, second]);
  const result = extended.get("bonds");
  expect(Array.from(result.copy("atomi") as BigUint64Array)).toEqual([0n, 2n]);
  expect(Array.from(result.copy("flags") as boolean[])).toEqual([true, false]);
  expect(result.dtype("vector")).toBe("i16");
  expect(result.shape("vector")).toEqual([2, 2]);
  expect(Array.from(result.copy("vector") as Int16Array)).toEqual([1, 2, 3, 4]);
});
