import { AtomSpecies } from "@molcrafts/molvis-core";
import { Frame, fillAtomicNumbers } from "@molcrafts/molvis-core/molrs";
import type { MoleculeData } from "@molcrafts/molvis-sketch";
import { describe, expect, it, rstest } from "@rstest/core";

rstest.mock("@molcrafts/molvis-core/element-picker", () => ({}));
rstest.doMock("@molcrafts/molvis-stage", () => ({
  Frame,
  fillAtomicNumbers,
  MemoryDataSource: class {
    readonly frameCount = 1;
    constructor(readonly frame: Frame) {}
  },
  primaryDataSource: (pipeline: { source?: unknown }) => pipeline.source,
}));

/** A frame's species and bonded species pairs, read before it is freed. */
function contents(frame: Frame) {
  const atoms = frame.get("atoms");
  const elements = new AtomSpecies(atoms).symbols();
  const bonds = frame.has("bonds") ? frame.get("bonds") : undefined;
  const from = bonds ? (bonds.copy("atomi") as BigUint64Array) : [];
  const to = bonds ? (bonds.copy("atomj") as BigUint64Array) : [];
  const pairs = Array.from(from, (row, i) =>
    [elements[Number(row)], elements[Number(to[i])]].sort().join("-"),
  );
  return {
    elements: [...elements].sort(),
    bonds: pairs.sort(),
    z: Array.from(atoms.copy("z") as Float64Array),
  };
}

/** A stage whose scene has `source` as its primary source (none when omitted). */
function stage(source?: object) {
  const written: ReturnType<typeof contents>[] = [];
  const pipeline: { source?: object } = { source };
  const app = {
    modifierPipeline: pipeline,
    system: { trajectory: {} },
    world: { fit: rstest.fn() },
    applyPipeline: rstest.fn(async () => {}),
    addDataSource: rstest.fn(async (ds: { frame: Frame }) => {
      written.push(contents(ds.frame));
      pipeline.source = ds;
    }),
    events: { on: () => () => {} },
  };
  return { app, written };
}

const methanol = (): MoleculeData => ({
  atoms: [
    { element: "C", x: 0, y: 0, hydrogens: 3 },
    { element: "O", x: 1.54, y: 0, hydrogens: 1 },
  ],
  bonds: [{ i: 0, j: 1, order: 1 }],
});

describe("StageEndpoint.write", () => {
  it("writes the drawn atoms only, flat: implicit hydrogens are not added", async () => {
    const { StageEndpoint } = await import("../../src/link/stage_endpoint");
    const { app, written } = stage();
    const drawing = methanol();
    await new StageEndpoint(app as never, () => drawing).write(drawing);
    expect(written.at(-1)).toEqual({
      elements: ["C", "O"],
      bonds: ["C-O"],
      z: [0, 0],
    });
  });

  it("writes a drawn hydrogen with its bond", async () => {
    const { StageEndpoint } = await import("../../src/link/stage_endpoint");
    const { app, written } = stage();
    const drawing = methanol();
    drawing.atoms.push({ element: "H", x: 2, y: 1 });
    drawing.bonds.push({ i: 1, j: 2, order: 1 });
    await new StageEndpoint(app as never, () => drawing).write(drawing);
    expect(written.at(-1)?.elements).toEqual(["C", "H", "O"]);
    expect(written.at(-1)?.bonds).toEqual(["C-O", "H-O"]);
  });

  it("replaces a source's one structure in place, keeping the pipeline", async () => {
    const { StageEndpoint } = await import("../../src/link/stage_endpoint");
    const replaced: ReturnType<typeof contents>[] = [];
    const source = {
      frameCount: 1,
      trajectory: {
        replaceFrame: (_index: number, frame: Frame) =>
          replaced.push(contents(frame)),
      },
      preload: rstest.fn(async () => {}),
    };
    const { app } = stage(source);
    const drawing = methanol();
    await new StageEndpoint(app as never, () => drawing).write(drawing);
    expect(replaced).toEqual([
      { elements: ["C", "O"], bonds: ["C-O"], z: [0, 0] },
    ]);
    expect(app.addDataSource).not.toHaveBeenCalled();
    expect(source.preload).toHaveBeenCalledWith(0);
    expect(app.applyPipeline).toHaveBeenCalled();
  });

  it("refuses to replace a trajectory with a drawing", async () => {
    const { StageEndpoint } = await import("../../src/link/stage_endpoint");
    const { app } = stage({ frameCount: 12 });
    const drawing = methanol();
    await expect(
      new StageEndpoint(app as never, () => drawing).write(drawing),
    ).rejects.toThrow("trajectory of 12 frames");
  });
});

describe("StageEndpoint.read", () => {
  it("reads the source's structure, before the pipeline", async () => {
    const { StageEndpoint } = await import("../../src/link/stage_endpoint");
    const { app } = stage();
    const drawing = methanol();
    const endpoint = new StageEndpoint(app as never, () => drawing);
    await endpoint.write(drawing);
    const pipeline = app.modifierPipeline as {
      source: { frame: Frame; getFrame?: unknown };
    };
    pipeline.source.getFrame = async () => pipeline.source.frame;
    (app.system.trajectory as { currentIndex?: number }).currentIndex = 0;
    const read = await endpoint.read();
    expect(read.atoms.map((atom) => atom.element)).toEqual(["C", "O"]);
    expect(read.bonds).toHaveLength(1);
  });

  it("refuses a scene larger than a sketch shows", async () => {
    const { SKETCH_ATOM_LIMIT, StageEndpoint } = await import(
      "../../src/link/stage_endpoint"
    );
    const big = new Frame();
    const atoms = big.createBlock("atoms");
    atoms.set("element", Array(SKETCH_ATOM_LIMIT + 1).fill("C"));
    atoms.free();
    const { app } = stage({ frameCount: 1, getFrame: async () => big });
    (app.system.trajectory as { currentIndex?: number }).currentIndex = 0;
    await expect(
      new StageEndpoint(app as never, () => ({ atoms: [], bonds: [] })).read(),
    ).rejects.toThrow(`up to ${SKETCH_ATOM_LIMIT}`);
  });
});
