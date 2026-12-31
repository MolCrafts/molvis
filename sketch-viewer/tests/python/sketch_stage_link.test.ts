import {
  Conformer,
  Frame,
  fillAtomicNumbers,
} from "@molcrafts/molvis-core/molrs";
import type { MoleculeData } from "@molcrafts/molvis-sketch";
import { describe, expect, it, rstest } from "@rstest/core";
import {
  LinkedStage,
  type LinkState,
  type MoleculeEndpoint,
  SketchStageLink,
} from "../../src/python/sketch_stage_link";

const carbon = (): MoleculeData => ({
  atoms: [{ element: "C", x: 0, y: 0 }],
  bonds: [],
});

class Endpoint implements MoleculeEndpoint {
  data = carbon();
  writes: MoleculeData[] = [];
  listeners = new Set<() => void>();
  beforeWrite: (() => Promise<void>) | null = null;
  error: Error | null = null;
  read(): MoleculeData {
    return structuredClone(this.data);
  }
  async write(data: MoleculeData): Promise<void> {
    if (this.beforeWrite) await this.beforeWrite();
    if (this.error) throw this.error;
    this.writes.push(structuredClone(data));
    this.change(data);
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    listener();
    return () => {
      this.listeners.delete(listener);
    };
  }
  change(data: MoleculeData): void {
    this.data = structuredClone(data);
    for (const listener of this.listeners) listener();
  }
}

describe("SketchStageLink", () => {
  it("clears an embedding error when undo returns to the last synchronized molecule", async () => {
    const sketch = new Endpoint();
    const stage = new Endpoint();
    const states: LinkState[] = [];
    const link = new SketchStageLink(sketch, stage, (state) =>
      states.push(state),
    );
    await link.start();
    stage.error = new Error("Invalid valence");
    sketch.change({
      atoms: [{ element: "N", x: 0, y: 0, charge: 9 }],
      bonds: [],
    });
    await link.syncFrom("sketch");
    expect(states.at(-1)?.kind).toBe("error");
    sketch.change(carbon());
    await link.syncFrom("sketch");
    expect(states.at(-1)).toEqual({ kind: "ready" });
    expect(stage.writes).toHaveLength(1);
    expect(await link.stop()).toBe(SketchStageLink.topologyOf(carbon()));
  });
  it("keeps a restored 3D conformation instead of embedding it again", async () => {
    const sketch = new Endpoint();
    const stage = new Endpoint();
    stage.data = { atoms: [{ element: "C", x: 31, y: 23 }], bonds: [] };
    const link = new SketchStageLink(sketch, stage, () => {});
    await link.start(sketch.data);
    expect(stage.writes).toHaveLength(0);
    expect(stage.data.atoms[0].x).toBe(31);
    await link.stop();
  });
  it("does nothing until started and initializes 3D from the drawing once", async () => {
    const sketch = new Endpoint();
    const stage = new Endpoint();
    const link = new SketchStageLink(sketch, stage, () => {});
    expect(stage.writes).toEqual([]);
    await link.start();
    expect(stage.writes).toEqual([carbon()]);
    expect(sketch.writes).toEqual([]);
    await link.stop();
  });

  it("propagates atom, charge and bond edits in either direction without echoes", async () => {
    const sketch = new Endpoint();
    const stage = new Endpoint();
    const link = new SketchStageLink(sketch, stage, () => {});
    await link.start();
    const amine: MoleculeData = {
      atoms: [{ element: "N", x: 0, y: 0, charge: 1 }],
      bonds: [],
    };
    sketch.change(amine);
    await link.syncFrom("sketch");
    expect(stage.data).toEqual(amine);
    const bonded: MoleculeData = {
      atoms: [...amine.atoms, { element: "O", x: 1, y: 1 }],
      bonds: [{ i: 0, j: 1, order: 2 }],
    };
    stage.change(bonded);
    await link.syncFrom("stage");
    expect(sketch.data).toEqual(bonded);
    expect(sketch.writes).toHaveLength(1);
    expect(stage.writes).toHaveLength(2);
    await link.stop();
  });

  it("does not replace either geometry for layout, color, selection or camera notifications", async () => {
    const sketch = new Endpoint();
    const stage = new Endpoint();
    const link = new SketchStageLink(sketch, stage, () => {});
    await link.start();
    sketch.change({
      atoms: [{ element: "C", x: 20, y: 12, color: "#ff0000" }],
      bonds: [],
    });
    await link.syncFrom("sketch");
    stage.change({ atoms: [{ element: "C", x: 5, y: 8 }], bonds: [] });
    await link.syncFrom("stage");
    expect(stage.writes).toHaveLength(1);
    expect(sketch.writes).toHaveLength(0);
    await link.stop();
  });

  it("applies the newest drawing when it changes during an asynchronous update", async () => {
    const sketch = new Endpoint();
    const stage = new Endpoint();
    let release: () => void = () => {};
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    stage.beforeWrite = () => waiting;
    const link = new SketchStageLink(sketch, stage, () => {});
    const running = link.start();
    await Promise.resolve();
    sketch.change({ atoms: [{ element: "O", x: 0, y: 0 }], bonds: [] });
    release();
    await running;
    expect(stage.data.atoms[0].element).toBe("O");
    await link.stop();
  });

  it("keeps the drawing intact on failure and permits a retry", async () => {
    const sketch = new Endpoint();
    const stage = new Endpoint();
    const states: LinkState[] = [];
    stage.error = new Error("Invalid valence");
    const link = new SketchStageLink(sketch, stage, (state) =>
      states.push(state),
    );
    await link.start();
    expect(states.at(-1)).toEqual({
      kind: "error",
      source: "sketch",
      message: "Invalid valence",
    });
    expect(sketch.data).toEqual(carbon());
    stage.error = null;
    await link.syncFrom("sketch");
    expect(states.at(-1)).toEqual({ kind: "ready" });
    await link.stop();
  });

  it("unsubscribes immediately and waits for an in-flight write before teardown", async () => {
    const sketch = new Endpoint();
    const stage = new Endpoint();
    let release: () => void = () => {};
    stage.beforeWrite = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    const states: LinkState[] = [];
    const link = new SketchStageLink(sketch, stage, (state) =>
      states.push(state),
    );
    const running = link.start();
    await Promise.resolve();
    const stopped = link.stop();
    expect(sketch.listeners.size).toBe(0);
    expect(stage.listeners.size).toBe(0);
    sketch.change({ atoms: [], bonds: [] });
    release();
    const [, topology] = await Promise.all([running, stopped]);
    expect(topology).toBe(SketchStageLink.topologyOf(carbon()));
    expect(states.some((state) => state.kind === "ready")).toBe(false);
    expect(stage.writes).toHaveLength(1);
  });

  it("does not certify a frame when a later Stage edit overtakes the final read", async () => {
    const sketch = new Endpoint();
    const stage = new Endpoint();
    const link = new SketchStageLink(sketch, stage, () => {});
    await link.start();
    stage.change(carbon());
    stage.change({ atoms: [], bonds: [] });
    expect(await link.stop()).toBeNull();
    expect(sketch.data).toEqual(carbon());
  });

  it("discards a partially applied scene if conversion fails after detaching", async () => {
    const sketch = new Endpoint();
    const stage = new Endpoint();
    const link = new SketchStageLink(sketch, stage, () => {});
    await link.start();
    stage.beforeWrite = async () => {
      await Promise.resolve();
      stage.change(sketch.read());
      throw new Error("Scene replacement failed");
    };
    sketch.change({ atoms: [], bonds: [] });
    await Promise.resolve();
    expect(await link.stop()).toBeNull();
    expect(sketch.data.atoms).toHaveLength(0);
  });
});

// Exercise the standalone editor's pane with real Sketch and MolRS conversion.
// Only the renderer and its trajectory handoff need a browser substitute.
class Renderer {
  static latest: Renderer;
  frame: Frame | null = null;
  world = { fit() {} };
  historyChanged?: () => void;
  events = {
    on: (_name: string, listener: () => void) => {
      this.historyChanged = listener;
      return () => {
        this.historyChanged = undefined;
      };
    },
  };
  duringExport?: (frame: Frame) => void;
  duringReplace?: () => void;
  destroy = rstest.fn(() => this.frame?.free());

  constructor() {
    Renderer.latest = this;
  }
  start() {}
  setMode() {}
  async replaceScene({ frames }: { frames: Frame[] }) {
    this.frame?.free();
    this.frame = frames[0];
    this.duringReplace?.();
  }
  async execute() {
    const frame = new Frame();
    for (const name of this.frame!.keys())
      frame.set(name, this.frame!.get(name));
    const atomIds = Array.from(
      { length: frame.get("atoms").nRows },
      (_, i) => i,
    );
    this.duringExport?.(frame);
    return { frame, atomIds };
  }
}

rstest.mock("@molcrafts/molvis-core/element-picker", () => ({}));
rstest.doMock("@molcrafts/molvis-stage", () => ({
  Conformer,
  Frame,
  fillAtomicNumbers,
  ModeType: { Edit: "edit" },
  Trajectory: class {
    constructor(readonly frames: Frame[]) {}
  },
  Molvis: Renderer,
}));

const ethanol: MoleculeData = {
  atoms: [
    { element: "C", x: 0, y: 0 },
    { element: "C", x: 1.5, y: 0 },
    { element: "O", x: 2.2, y: 1.2 },
  ],
  bonds: [
    { i: 0, j: 1, order: 1 },
    { i: 1, j: 2, order: 1 },
  ],
};
const edited = {
  x: [2.13, 3.625, 4.15],
  y: [1.24, 1.12, 2.23],
  z: [-0.44321, -0.20816, 0.54789],
};

async function showEthanol() {
  const sketch = new Endpoint();
  sketch.change(ethanol);
  const states: LinkState[] = [];
  const pane = new LinkedStage({} as HTMLElement, sketch, (state) =>
    states.push(state),
  );
  await pane.setOpen(true);
  expect(states.at(-1)).toEqual({ kind: "ready" });
  const renderer = Renderer.latest;
  for (const [axis, values] of Object.entries(edited)) {
    renderer.frame!.get("atoms").set(axis, Float64Array.from(values));
  }
  return { pane, sketch, renderer, states };
}

describe("LinkedStage", () => {
  for (const stereo of ["up", "down", "none"] as const) {
    it(`pending Stage read cannot certify newer drawing stereo (${stereo}) on close`, async () => {
      const { pane, sketch, renderer, states } = await showEthanol();
      const drawing = sketch.read();
      drawing.bonds[0].stereo = stereo;
      drawing.bonds[0].color = "#123456";
      // The Stage export has begun, but read() still has to merge the
      // drawing's styling into its 2D depiction.
      renderer.historyChanged!();
      const closing = pane.setOpen(false);
      sketch.change(drawing);
      await closing;
      await pane.setOpen(true);
      try {
        expect(sketch.data).toEqual(drawing);
        if (stereo === "none") {
          expect(states.at(-1)).toEqual({ kind: "ready" });
          const atoms = Renderer.latest.frame!.get("atoms");
          const z = atoms.copy("z") as Float64Array;
          expect(Math.abs(z[0] - edited.z[0])).toBeLessThanOrEqual(1e-6);
        } else {
          expect(states.at(-1)).toMatchObject({
            kind: "error",
            source: "sketch",
          });
          expect(Renderer.latest.frame).toBeNull();
          sketch.data = structuredClone(ethanol);
          await pane.retry("sketch");
          expect(states.at(-1)).toEqual({ kind: "ready" });
        }
      } finally {
        await pane.destroy();
      }
    });
  }

  for (const change of ["swap endpoints", "reorder bonds"]) {
    it(`retains the conformation for equivalent undirected bonds during capture (${change})`, async () => {
      const { pane, sketch, renderer } = await showEthanol();
      renderer.duringExport = () => {
        const drawing = sketch.read();
        if (change === "swap endpoints") {
          const bond = drawing.bonds[1];
          [bond.i, bond.j] = [bond.j, bond.i];
        } else {
          drawing.bonds.reverse();
        }
        sketch.change(drawing);
      };
      await pane.setOpen(false);
      await pane.setOpen(true);
      try {
        const atoms = Renderer.latest.frame!.get("atoms");
        for (const [axis, values] of Object.entries(edited)) {
          const actual = atoms.copy(axis) as Float64Array;
          for (const [i, value] of values.entries()) {
            expect(Math.abs(actual[i] - value)).toBeLessThanOrEqual(1e-6);
          }
        }
      } finally {
        await pane.destroy();
      }
    });
  }

  it("Show → Hide → reopen restores edited ethanol xyz within 1e-6 Å after a depiction move during capture", async () => {
    const { pane, sketch, renderer } = await showEthanol();
    renderer.duringExport = () => {
      const moved = sketch.read();
      moved.atoms[0].x += 4;
      sketch.change(moved);
    };
    await pane.setOpen(false);
    expect(renderer.destroy).toHaveBeenCalledTimes(1);
    await pane.setOpen(true);
    const atoms = Renderer.latest.frame!.get("atoms");
    for (const [axis, values] of Object.entries(edited)) {
      const actual = atoms.copy(axis) as Float64Array;
      expect(actual).toHaveLength(values.length);
      for (const [i, value] of values.entries()) {
        expect(Math.abs(actual[i] - value)).toBeLessThanOrEqual(1e-6);
      }
    }
    await pane.destroy();
  });

  it("regenerates acetaldehyde when the C–O bond changes during ethanol capture and frees the rejected Frame once", async () => {
    const { pane, sketch, renderer } = await showEthanol();
    let releases = 0;
    renderer.duringExport = (frame) => {
      const free = frame.free.bind(frame);
      frame.free = () => {
        releases++;
        free();
      };
      const aldehyde = sketch.read();
      aldehyde.bonds[1].order = 2;
      sketch.change(aldehyde);
    };
    const closing = pane.setOpen(false);
    await Promise.all([closing, pane.setOpen(true)]);
    const frame = Renderer.latest.frame!;
    expect(
      Array.from(frame.get("bonds").copy("bond_number") as BigUint64Array),
    ).toEqual([1n, 2n]);
    expect(
      Array.from(frame.get("atoms").copy("z") as Float64Array),
    ).not.toEqual(edited.z);
    await pane.destroy();
    expect(releases).toBe(1);
  });

  it("hides during conversion, waits for the applied frame and reopens it", async () => {
    const { pane, sketch, renderer } = await showEthanol();
    let captured: Frame | undefined;
    renderer.duringExport = (frame) => {
      captured = frame;
    };
    const closing = new Promise<void>((resolve) => {
      renderer.duringReplace = () => resolve(pane.setOpen(false));
    });
    const amine = sketch.read();
    amine.atoms[2].element = "N";
    sketch.change(amine);
    await closing;
    expect(renderer.destroy).toHaveBeenCalledTimes(1);
    await pane.setOpen(true);
    expect(Renderer.latest.frame).toBe(captured);
    const atoms = Renderer.latest.frame!.get("atoms");
    expect(Array.from(atoms.copy("atomic_number") as BigUint64Array)).toEqual([
      6n,
      6n,
      7n,
    ]);
    await pane.destroy();
  });

  it("preserves unsupported stereo added during close and allows retry after correction", async () => {
    const { pane, sketch, states, renderer } = await showEthanol();
    const stereo = sketch.read();
    stereo.bonds[0].stereo = "up";
    renderer.duringExport = () => sketch.change(stereo);
    await pane.setOpen(false);
    await pane.setOpen(true);
    expect(states.at(-1)).toMatchObject({ kind: "error", source: "sketch" });
    expect(sketch.data).toEqual(stereo);
    expect(Renderer.latest.frame).toBeNull();
    sketch.data = structuredClone(ethanol);
    await pane.retry("sketch");
    expect(states.at(-1)).toEqual({ kind: "ready" });
    expect(Renderer.latest.frame!.get("atoms").nRows).toBe(3);
    await pane.destroy();
  });
});
