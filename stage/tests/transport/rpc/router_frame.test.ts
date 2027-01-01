import type { Reversible } from "@molcrafts/molvis-core/command";
import { describe, expect, it, rstest } from "@rstest/core";
import "../../setup_wasm";
import type { Vector3 } from "@babylonjs/core";
import { type Box, Frame } from "@molcrafts/molvis-core/molrs";
import type { MolvisApp } from "../../../src/app";
import { DrawAtomCommand, DrawBondCommand } from "../../../src/commands/draw";
import { CommandManager } from "../../../src/commands/manager";
import { PlaceMoleculeCommand } from "../../../src/commands/place_molecule";
import { AtomSource, BondSource } from "../../../src/entity_source";
import {
  type BackendStateSync,
  EventEmitter,
  type MolvisEventMap,
} from "../../../src/events";
import type { SceneIndex } from "../../../src/scene_index";
import { materializeFrameFromScene } from "../../../src/scene_sync";
import { System } from "../../../src/system";
import type { Trajectory } from "../../../src/system/trajectory";
import { RPCRouter } from "../../../src/transport/rpc/router";

function request(method: string, params: unknown) {
  return { jsonrpc: "2.0", id: 1, method, params };
}

/**
 * Minimal app: draw_* routes to Edit commands (working tree), set_trajectory
 * still replaces. No molrs frame-surgery helpers in the draw path.
 */
function fakeApp() {
  const events = new EventEmitter<MolvisEventMap>();
  const snapshots: BackendStateSync[] = [];
  events.on("backend-state-sync", (snapshot) => snapshots.push(snapshot));
  const state: {
    trajectory?: Trajectory;
    executed: unknown[];
    commits: number;
    nextAtomId: number;
    atoms: Map<number, { x: number; y: number; z: number; element: string }>;
    /** Frames handed to `app.appendFrame`, in arrival order. */
    appended: unknown[];
    /** Length of the live trajectory as the fake app sees it. */
    nFrames: number;
    /** Indices passed to `app.seekFrame`. */
    seeks: number[];
    /** How many times the camera was re-framed. */
    fits: number;
    /** How many times the pipeline was rebuilt. */
    rebuilds: number;
  } = {
    executed: [],
    commits: 0,
    nextAtomId: 0,
    atoms: new Map(),
    appended: [],
    nFrames: 0,
    seeks: [],
    fits: 0,
    rebuilds: 0,
  };

  const app = {
    events,
    get frame() {
      return undefined;
    },
    system: {
      frame: undefined,
      get trajectory() {
        return { length: state.nFrames };
      },
      updateCurrentFrame: () => {},
    },
    modifierPipeline: {
      getEntries: () => [],
      modifiers: () => [],
      sources: () => [],
      session: () => null,
    },
    world: {
      sceneIndex: {
        getNextAtomId: () => state.nextAtomId,
        getNextBondId: () => 0,
        metaRegistry: {
          atoms: {
            getMeta: (id: number) => {
              const a = state.atoms.get(id);
              if (!a) return null;
              return {
                type: "atom" as const,
                atomId: id,
                element: a.element,
                position: { x: a.x, y: a.y, z: a.z },
              };
            },
          },
        },
      },
      fit: () => {
        state.fits += 1;
      },
      reset: () => {},
      renderOnce: () => {},
    },
    commandManager: {
      execute: async (cmd: {
        do: () => Promise<unknown> | unknown;
        constructor: { name: string };
      }) => {
        state.executed.push(cmd);
        // Simulate command effects without Babylon/artist.
        if (cmd instanceof DrawAtomCommand) {
          const id = state.nextAtomId++;
          // DrawAtomCommand already reserved id in constructor via getNextAtomId
          // — read position from the command private fields via do mock.
          const result = { atomId: id };
          // Positions: re-run a thin stub by inspecting params from a second path
          return result;
        }
        if (cmd instanceof DrawBondCommand) {
          return { bondId: 0 };
        }
        if (cmd instanceof PlaceMoleculeCommand) {
          return undefined;
        }
        return cmd.do();
      },
    },
    commitScene: () => {
      state.commits += 1;
    },
    setTrajectory: async (trajectory: Trajectory) => {
      state.trajectory = trajectory;
      state.nFrames = trajectory.indexedLength;
    },
    appendFrame: async (frame: unknown) => {
      state.appended.push(frame);
      const installedScene = state.nFrames === 0;
      state.nFrames += 1;
      return { index: state.nFrames - 1, installedScene };
    },
    seekFrame: async (index: number) => {
      state.seeks.push(index);
    },
    applyPipeline: async () => {
      state.rebuilds += 1;
      return null;
    },
    artist: {
      drawBox: () => {},
    },
  } as unknown as MolvisApp;

  // Patch execute to record atom positions for draw_atom (after handler builds cmd).
  // `execute` is generic in the command's result, so the fake has to be too:
  // each branch stands in for the result the real command would have produced.
  const originalExecute = app.commandManager.execute.bind(app.commandManager);
  app.commandManager.execute = async <T>(cmd: Reversible<T>): Promise<T> => {
    state.executed.push(cmd);
    if (cmd instanceof DrawAtomCommand) {
      // Access private fields through the command's do return after real partial run
      // is not possible without artist — allocate id and store a placeholder at origin
      // unless we can read Vector3 from the command.
      const anyCmd = cmd as unknown as {
        position: { x: number; y: number; z: number };
        options: { element: string };
        atomId: number;
      };
      // DrawAtomCommand constructor already took next id; keep map in sync.
      const id =
        typeof anyCmd.atomId === "number" ? anyCmd.atomId : state.nextAtomId++;
      if (id >= state.nextAtomId) state.nextAtomId = id + 1;
      const pos = anyCmd.position;
      state.atoms.set(id, {
        x: pos.x,
        y: pos.y,
        z: pos.z,
        element: anyCmd.options.element,
      });
      return { atomId: id } as T;
    }
    if (cmd instanceof DrawBondCommand) {
      return { bondId: 0 } as T;
    }
    if (cmd instanceof PlaceMoleculeCommand) {
      const n = 3; // WATER fixture
      state.nextAtomId += n;
      return undefined as T;
    }
    return originalExecute(cmd);
  };

  return { app, state, snapshots, router: new RPCRouter(app) };
}

const WATER = {
  blocks: {
    atoms: {
      columns: {
        x: { dtype: "f64", data: [0, 0, 0], shape: [3] },
        y: { dtype: "f64", data: [0, 1, -1], shape: [3] },
        z: { dtype: "f64", data: [0, 0, 0], shape: [3] },
        element: { dtype: "string", data: ["O", "H", "H"], shape: [3] },
        charge: { dtype: "f64", data: [-0.8, 0.4, 0.4], shape: [3] },
      },
    },
    bonds: {
      columns: {
        atomi: { dtype: "u64", data: [0, 0], shape: [2] },
        atomj: { dtype: "u64", data: [1, 2], shape: [2] },
        order: { dtype: "f64", data: [1, 1], shape: [2] },
      },
    },
  },
};

function withBuffers(frame: {
  blocks: Record<
    string,
    {
      columns: Record<
        string,
        { dtype: string; data: unknown; shape: number[] }
      >;
    }
  >;
}) {
  const buffers: DataView[] = [];
  const blocks: Record<string, { columns: Record<string, unknown> }> = {};
  for (const [blockName, block] of Object.entries(frame.blocks)) {
    const columns: Record<string, unknown> = {};
    for (const [name, column] of Object.entries(block.columns)) {
      if (column.dtype === "string") {
        columns[name] = column;
        continue;
      }
      const values = column.data as number[];
      const data =
        column.dtype === "u64"
          ? new BigUint64Array(values.map(BigInt))
          : column.dtype === "u32"
            ? new Uint32Array(values)
            : new Float64Array(values);
      buffers.push(new DataView(data.buffer));
      columns[name] = {
        dtype: column.dtype,
        data: { __molvis_buffer__: true, index: buffers.length - 1 },
        shape: column.shape,
      };
    }
    blocks[blockName] = { columns };
  }
  return { payload: { blocks }, buffers };
}

describe("scene.new_frame", () => {
  it("rejects malformed params and clear without replacing a loaded trajectory", async () => {
    const { state, router } = fakeApp();
    const { payload, buffers } = withBuffers(WATER);
    await router.execute(
      request("scene.set_trajectory", { frames: [payload, payload] }),
      buffers,
    );
    const trajectory = state.trajectory;
    expect(state.nFrames).toBe(2);

    for (const params of [
      null,
      [],
      [false],
      false,
      0,
      "clear",
      { clear: null },
      { clear: "false" },
      { clear: 0 },
      { clear: [] },
    ]) {
      const response = await router.execute(
        JSON.stringify(request("scene.new_frame", params)),
      );
      expect(response.content).toMatchObject({
        id: 1,
        error: { code: -32602 },
      });
    }
    expect(state.trajectory).toBe(trajectory);
    expect(state.nFrames).toBe(2);
    expect(state.fits).toBe(1);
    expect(state.rebuilds).toBe(1);
  });

  it("keeps clear=false a no-op and clears by default", async () => {
    const { state, router } = fakeApp();
    const keep = await router.execute(
      request("scene.new_frame", { clear: false }),
    );
    expect(keep.content.result).toEqual({ success: true });
    expect(state.trajectory).toBeUndefined();
    const clear = await router.execute({
      jsonrpc: "2.0",
      id: 2,
      method: "scene.new_frame",
    });
    expect(clear.content.result).toEqual({ success: true });
    expect(state.nFrames).toBe(1);
    expect(state.rebuilds).toBe(1);
  });
});

describe("scene.draw_frame (edit working tree)", () => {
  it("places via PlaceMoleculeCommand and does not setTrajectory", async () => {
    const { state, router } = fakeApp();
    const { payload, buffers } = withBuffers(WATER);

    const response = await router.execute(
      request("scene.draw_frame", { frame: payload }),
      buffers,
    );

    expect(response.content.error).toBeUndefined();
    expect(state.trajectory).toBeUndefined();
    expect(state.executed.some((c) => c instanceof PlaceMoleculeCommand)).toBe(
      true,
    );
    const result = response.content.result as { atomIds: number[] };
    expect(result.atomIds).toHaveLength(3);
  });

  it("reports the offending block.column when a payload is malformed", async () => {
    const { router } = fakeApp();
    const response = await router.execute(
      request("scene.draw_frame", {
        frame: {
          blocks: {
            atoms: {
              columns: { x: { dtype: "f64", data: [0, 1, 2], shape: [3] } },
            },
          },
        },
      }),
    );

    expect(response.content.error?.code).toBe(-32602);
    expect(response.content.error?.message).toMatch(/atoms\.x/);
    expect(response.content.error?.data).toEqual({ path: "atoms.x" });
  });

  it("refuses a top-level box instead of ignoring it", async () => {
    const { router } = fakeApp();
    const { payload, buffers } = withBuffers(WATER);
    const response = await router.execute(
      request("scene.draw_frame", {
        frame: payload,
        box: { h: [], origin: [] },
      }),
      buffers,
    );
    expect(response.content.error?.code).toBe(-32602);
    expect(response.content.error?.message).toMatch(/box: unknown parameter/);
  });

  it("still rejects visual options on a data command", async () => {
    const { router } = fakeApp();
    const response = await router.execute(
      request("scene.draw_frame", {
        frame: { blocks: {} },
        options: { style: "spacefill" },
      }),
    );
    expect(response.content.error?.code).toBe(-32602);
    expect(response.content.error?.message).toMatch(
      /options: unknown parameter/,
    );
  });

  it("errors when the frame has no atoms", async () => {
    const { router } = fakeApp();
    const response = await router.execute(
      request("scene.draw_frame", { frame: { blocks: {} } }),
    );
    expect(response.content.error?.code).toBe(-32602);
    expect(response.content.error?.message).toMatch(/no atoms/);
  });
});

describe("scene.draw_atom / draw_bond / commit", () => {
  it("rejects invalid coordinates and blank symbols without adding edits or history", async () => {
    const { app, router } = sceneApp();
    const atom = { x: 0, y: -1.5, z: 0.2, element: "O" };
    for (const patch of [
      { x: null },
      { y: false },
      { z: true },
      { x: "  " },
      { y: "" },
      { z: [1] },
      { x: Infinity },
      { element: "  " },
      { element: "\t" },
    ]) {
      const response = await router.execute(
        request("scene.draw_atom", { ...atom, ...patch }),
      );
      expect(response.content.error?.code).toBe(-32602);
    }
    expect(app.commandManager.canUndo()).toBe(false);
    const valid = await router.execute(request("scene.draw_atom", atom));
    expect(valid.content.result).toMatchObject({ atomId: 0 });
    expect(app.world.sceneIndex.metaRegistry.atoms.getMeta(0)).toMatchObject({
      element: "O",
      position: { x: 0, y: -1.5, z: 0.2 },
    });
  });

  it("checks endpoint safety and explicit orders before recording any bond", async () => {
    const { app, router, bondOrders } = sceneApp();
    for (const x of [0, 1]) {
      await router.execute(
        request("scene.draw_atom", { x, y: 0, z: 0, element: "C" }),
      );
    }
    const ends = { atomi: 0, atomj: 1 };
    for (const key of ["atomi", "atomj"]) {
      const response = await router.execute(
        request("scene.draw_bond", {
          ...ends,
          [key]: Number.MAX_SAFE_INTEGER + 1,
        }),
      );
      expect(response.content.error?.code).toBe(-32602);
      expect(response.content.error?.message).toMatch(/working tree/);
    }
    for (const order of [null, true, "2", 0, -1, 1.5, 4, Infinity, NaN]) {
      const response = await router.execute(
        request("scene.draw_bond", { ...ends, order }),
      );
      expect(response.content.error?.code).toBe(-32602);
    }
    expect(bondOrders).toEqual([]);
    expect(await app.commandManager.undo()).toBe(true);
    expect(await app.commandManager.undo()).toBe(true);
    expect(app.commandManager.canUndo()).toBe(false);
  });

  it("draw_atom uses DrawAtomCommand and returns atomId", async () => {
    const { state, router } = fakeApp();
    const response = await router.execute(
      request("scene.draw_atom", {
        x: 0,
        y: 0,
        z: 0,
        element: "O",
      }),
    );
    expect(response.content.error).toBeUndefined();
    expect(state.executed.some((c) => c instanceof DrawAtomCommand)).toBe(true);
    expect((response.content.result as { atomId: number }).atomId).toBe(0);
  });

  it("draw_bond requires atoms already in the working tree", async () => {
    const { router } = fakeApp();
    const response = await router.execute(
      request("scene.draw_bond", { atomi: 0, atomj: 1 }),
    );
    expect(response.content.error?.message).toMatch(/working tree/);
  });

  it("draw_bond records one undoable edit for default and explicit Lewis orders", async () => {
    const { app, router, bondOrders } = sceneApp();
    await router.execute(
      request("scene.draw_atom", { x: 0, y: 0, z: 0, element: "O" }),
    );
    await router.execute(
      request("scene.draw_atom", { x: 1, y: 0, z: 0, element: "H" }),
    );
    app.commandManager.clearHistory();
    for (const params of [{}, { order: 1 }, { order: 2 }, { order: 3 }]) {
      const response = await router.execute(
        request("scene.draw_bond", { atomi: 0, atomj: 1, ...params }),
      );
      expect(response.content.error).toBeUndefined();
      expect(await app.commandManager.undo()).toBe(true);
      expect(app.commandManager.canUndo()).toBe(false);
    }
    expect(bondOrders).toEqual([1, 1, 2, 3]);
  });

  it("commit calls commitScene (Ctrl+S path)", async () => {
    const { state, router } = fakeApp();
    const response = await router.execute(request("scene.commit", {}));
    expect(response.content.error).toBeUndefined();
    expect(state.commits).toBe(1);
  });
});

describe("scene.set_trajectory", () => {
  it("takes each frame's own box rather than a parallel array", async () => {
    const { state, router } = fakeApp();
    const { payload, buffers } = withBuffers(WATER);

    const response = await router.execute(
      request("scene.set_trajectory", { frames: [payload] }),
      buffers,
    );

    expect(response.content.error).toBeUndefined();
    expect(state.trajectory?.length).toBe(1);
  });

  it("infers no elements a frame does not carry", async () => {
    const { state, router } = fakeApp();
    const { payload, buffers } = withBuffers({
      blocks: {
        atoms: {
          columns: {
            x: { dtype: "f64", data: [0, 0, 0], shape: [3] },
            y: { dtype: "f64", data: [0, 1, -1], shape: [3] },
            z: { dtype: "f64", data: [0, 0, 0], shape: [3] },
            mass: { dtype: "f64", data: [16.0, 1.008, 1.008], shape: [3] },
          },
        },
      },
    });

    const response = await router.execute(
      request("scene.set_trajectory", { frames: [payload] }),
      buffers,
    );

    expect(response.content.error).toBeUndefined();
    const frame = await state.trajectory!.get(0);
    if (!frame) throw new Error("the trajectory has no frame 0");
    expect(frame.get("atoms").has("element")).toBe(false);
  });

  it("turns the symbols a frame carries into atomic numbers", async () => {
    const { state, router } = fakeApp();
    const { payload, buffers } = withBuffers(WATER);
    await router.execute(
      request("scene.set_trajectory", { frames: [payload] }),
      buffers,
    );
    const frame = await state.trajectory!.get(0);
    if (!frame) throw new Error("the trajectory has no frame 0");
    expect(frame.get("atoms").has("atomic_number")).toBe(true);
  });

  it("refuses the old parallel boxes array", async () => {
    const { router } = fakeApp();
    const { payload, buffers } = withBuffers(WATER);
    const response = await router.execute(
      request("scene.set_trajectory", { frames: [payload], boxes: [null] }),
      buffers,
    );
    expect(response.content.error?.code).toBe(-32602);
    expect(response.content.error?.message).toMatch(/boxes: unknown parameter/);
  });
});

describe("trajectory normalization errors", () => {
  const coord = { dtype: "f64", data: new Float64Array([0.5]), shape: [1] };
  const cases = [
    ...["element", "species", "symbol"].map((name) => ({
      label: `unknown symbol in ${name}`,
      columns: { [name]: { dtype: "string", data: ["Xx"] } },
      path: `atoms.${name}`,
    })),
    {
      label: "mixed scaled and real coordinates",
      columns: { xs: coord, yu: coord, zu: coord },
      path: expect.stringMatching(/^atoms(\.|$)/),
    },
    {
      label: "scaled coordinates without a box",
      columns: { xsu: coord, ysu: coord, zsu: coord },
      path: expect.stringMatching(/^(atoms|box)(\.|$)/),
    },
  ];

  for (const method of ["scene.set_trajectory", "scene.apply_state"]) {
    for (const { label, columns, path } of cases) {
      it(`${method} locates ${label} in the second frame`, async () => {
        const { router, snapshots, state } = fakeApp();
        const { payload, buffers } = withBuffers(WATER);
        const bad = { blocks: { atoms: { columns } } };
        const free = rstest.spyOn(Frame.prototype, "free");
        try {
          const response = await router.execute(
            request(method, { frames: [payload, bad] }),
            buffers,
          );
          expect(snapshots).toHaveLength(0);
          expect(state.trajectory).toBeUndefined();
          expect(free).toHaveBeenCalledTimes(2);
          expect(response.content.error).toMatchObject({
            code: -32602,
            message: expect.stringContaining(`${method} frames[1]`),
            data: { path },
          });
        } finally {
          free.mockRestore();
        }
      });
    }
  }
});

describe("scene.apply_state", () => {
  it("replays the same coordinates, elements and cells as set_trajectory", async () => {
    const { router, state, snapshots } = fakeApp();
    const coords = {
      xu: { dtype: "f64", data: [1, 1.9572, 0.76], shape: [3] },
      yu: { dtype: "f64", data: [2, 2, 2.927], shape: [3] },
      zu: { dtype: "f64", data: [-3, -3, -3], shape: [3] },
    };
    const { payload, buffers } = withBuffers({
      blocks: {
        atoms: {
          columns: { ...coords, element: WATER.blocks.atoms.columns.element },
        },
      },
    });
    const { xu, yu, zu } = payload.blocks.atoms.columns;
    const frames = [
      { ...payload, box: cubicBox(0) },
      { blocks: { atoms: { columns: { xu, yu, zu } } }, box: cubicBox(10) },
    ];
    const initial = await router.execute(
      request("scene.set_trajectory", { frames }),
      buffers,
    );
    expect(initial.content.error).toBeUndefined();
    const replay = await router.execute(
      request("scene.apply_state", { frames }),
      buffers,
    );
    expect(replay.content.error).toBeUndefined();
    expect(snapshots).toHaveLength(1);
    const snapshot = snapshots[0];
    const trajectory = state.trajectory!;
    const atoms = snapshot.frames[0].get("atoms");
    const original = trajectory.currentFrame.get("atoms");
    for (const column of ["x", "y", "z", "atomic_number"]) {
      expect(atoms.copy(column)).toEqual(original.copy(column));
    }
    expect(
      Array.from(atoms.copy("atomic_number") as BigUint64Array, Number),
    ).toEqual([8, 1, 1]);
    expect(trajectory.currentBox).toBeUndefined();
    expect(snapshot.frames[0].box).toBeUndefined();
    expect(snapshot.boxes[0]).toBeUndefined();
    expect(snapshot.boxes[1]).toBeDefined();
    const anonymous = snapshot.frames[1].get("atoms");
    expect(Array.from(anonymous.copy("x") as Float64Array)).toEqual(
      coords.xu.data,
    );
    expect(anonymous.has("element")).toBe(false);
    expect(anonymous.has("atomic_number")).toBe(false);
  });

  it("emits a pipeline even with no frames", async () => {
    const { router, snapshots } = fakeApp();
    const pipeline = [
      { id: "m1", name: "Particles", capabilities: [], enabled: false },
    ];
    const response = await router.execute(
      request("scene.apply_state", { pipeline, frames: [] }),
    );
    expect(response.content.error).toBeUndefined();
    expect(snapshots).toMatchObject([{ pipeline, frames: [], boxes: [] }]);
  });

  it("discards both frames if the second cannot be normalized", async () => {
    const { router, snapshots } = fakeApp();
    const scaled = { dtype: "f64", data: new Float64Array([0.5]), shape: [1] };
    const columns = { xs: scaled, ys: scaled, zs: scaled };
    const frames = [{ blocks: {} }, { blocks: { atoms: { columns } } }];
    const free = rstest.spyOn(Frame.prototype, "free");
    try {
      const response = await router.execute(
        request("scene.apply_state", { frames }),
      );
      expect(response.content.error?.code).toBe(-32602);
      expect(response.content.error?.message).toMatch(
        /frames\[1\].*no simulation box/,
      );
      expect(snapshots).toHaveLength(0);
      expect(free).toHaveBeenCalledTimes(2);
    } finally {
      free.mockRestore();
    }
  });

  it.each(["scene.set_trajectory", "scene.apply_state"])(
    "%s frees the whole batch on a malformed second frame",
    async (method) => {
      const { router, state, snapshots } = fakeApp();
      const { payload, buffers } = withBuffers(WATER);
      const bad = {
        blocks: { atoms: { columns: { x: { dtype: "nope", data: [] } } } },
      };
      const free = rstest.spyOn(Frame.prototype, "free");
      try {
        const response = await router.execute(
          request(method, { frames: [payload, bad] }),
          buffers,
        );
        expect(response.content.error).toMatchObject({
          code: -32602,
          message: expect.stringContaining(`${method} frames[1]`),
          data: { path: "atoms.x" },
        });
        expect(snapshots).toHaveLength(0);
        expect(state.trajectory).toBeUndefined();
        expect(free).toHaveBeenCalledTimes(2);
      } finally {
        free.mockRestore();
      }
    },
  );
});

describe("scene.append_frame", () => {
  it("rejects nonboolean follow before appending or seeking", async () => {
    const { state, router } = fakeApp();
    const { payload, buffers } = withBuffers(WATER);
    await router.execute(
      request("scene.append_frame", { frame: payload }),
      buffers,
    );
    for (const follow of [null, "false", 0, 1, []]) {
      const response = await router.execute(
        request("scene.append_frame", { frame: payload, follow }),
        buffers,
      );
      expect(response.content.error?.code).toBe(-32602);
    }
    expect(state.appended).toHaveLength(1);
    expect(state.seeks).toEqual([]);
  });

  it("appends one frame and reports the new length", async () => {
    const { state, router } = fakeApp();
    const { payload, buffers } = withBuffers(WATER);

    const response = await router.execute(
      request("scene.append_frame", { frame: payload }),
      buffers,
    );

    expect(response.content.error).toBeUndefined();
    expect(response.content.result).toMatchObject({ index: 0, nFrames: 1 });
    expect(state.appended).toHaveLength(1);
  });

  it("frames the camera once, on the frame that installs the scene", async () => {
    // A stream that re-fits per step is unusable; a stream that never fits
    // leaves the first frame off-screen. Exactly one fit, on frame 0.
    const { state, router } = fakeApp();

    for (let i = 0; i < 4; i++) {
      const { payload, buffers } = withBuffers(WATER);
      await router.execute(
        request("scene.append_frame", { frame: payload }),
        buffers,
      );
    }

    expect(state.nFrames).toBe(4);
    expect(state.fits).toBe(1);
  });

  it("does not rebuild the pipeline for a mid-stream frame", async () => {
    // set_trajectory forces a full rebuild every call. Append must not, or
    // the changeKind fast path never gets a chance to classify.
    const { state, router } = fakeApp();

    for (let i = 0; i < 3; i++) {
      const { payload, buffers } = withBuffers(WATER);
      await router.execute(
        request("scene.append_frame", { frame: payload }),
        buffers,
      );
    }

    expect(state.rebuilds).toBe(1); // the installing frame only
  });

  it("follows the tail by default", async () => {
    const { state, router } = fakeApp();

    for (let i = 0; i < 3; i++) {
      const { payload, buffers } = withBuffers(WATER);
      await router.execute(
        request("scene.append_frame", { frame: payload }),
        buffers,
      );
    }

    // Frame 0 installed the scene (no seek); 1 and 2 followed.
    expect(state.seeks).toEqual([1, 2]);
  });

  it("leaves the playhead alone when follow is false", async () => {
    const { state, router } = fakeApp();

    for (let i = 0; i < 3; i++) {
      const { payload, buffers } = withBuffers(WATER);
      await router.execute(
        request("scene.append_frame", { frame: payload, follow: false }),
        buffers,
      );
    }

    expect(state.seeks).toEqual([]);
  });

  it("requires a frame payload", async () => {
    const { router } = fakeApp();
    const response = await router.execute(request("scene.append_frame", {}));
    expect(response.content.error?.code).toBe(-32602);
    expect(response.content.error?.message).toMatch(/frame: required/);
  });

  it("refuses a top-level box", async () => {
    const { router } = fakeApp();
    const { payload, buffers } = withBuffers(WATER);
    const response = await router.execute(
      request("scene.append_frame", { frame: payload, box: {} }),
      buffers,
    );
    expect(response.content.error?.code).toBe(-32602);
    expect(response.content.error?.message).toMatch(/box: unknown parameter/);
  });

  it("names itself in a decode error", async () => {
    const { router } = fakeApp();
    const response = await router.execute(
      request("scene.append_frame", {
        frame: {
          blocks: {
            atoms: { columns: { x: { dtype: "nope", data: [], shape: [0] } } },
          },
        },
      }),
    );
    expect(response.content.error?.message).toMatch(/scene\.append_frame/);
  });
});

/**
 * App whose scene HEAD is a real {@link System} and whose undo history is the
 * real {@link CommandManager}, so `draw_frame` runs PlaceMoleculeCommand end
 * to end. `commitScene` stands in for MolvisApp's: it materializes the edit
 * pool with HEAD as `sourceFrame` and installs the result as HEAD, which is
 * the part of the real commit that decides the saved frame's cell.
 */
function sceneApp() {
  const system = new System();
  const atoms = new AtomSource();
  const bonds = new BondSource();
  const sceneIndex = {
    metaRegistry: { atoms, bonds },
    markAllSaved() {},
    getNextAtomId: () => atoms.edits.size,
    getNextBondId: () => 0,
  } as unknown as SceneIndex;
  const drawnBoxes: Array<number[] | null> = [];
  const bondOrders: Array<number | undefined> = [];
  const app = {
    events: { emit() {} },
    system,
    get frame() {
      return system.frame;
    },
    modifierPipeline: { modifiers: () => [], session: () => null },
    styleManager: { getShowBox: () => true },
    world: { sceneIndex, renderOnce() {} },
    artist: {
      async drawAtom(
        position: Vector3,
        options: { element: string; atomId: number },
      ) {
        atoms.setEdit(options.atomId, {
          type: "atom",
          atomId: options.atomId,
          element: options.element,
          position: { x: position.x, y: position.y, z: position.z },
        });
        return { atomId: options.atomId, meshId: 0 };
      },
      async drawBond(
        start: Vector3,
        end: Vector3,
        options: {
          bondId: number;
          atomId1: number;
          atomId2: number;
          order?: number;
        },
      ) {
        bondOrders.push(options.order);
        bonds.setEdit(options.bondId, {
          type: "bond",
          bondId: options.bondId,
          atomId1: options.atomId1,
          atomId2: options.atomId2,
          bondType: options.order ?? 1,
          bondNumber: options.order ?? 1,
          start: { x: start.x, y: start.y, z: start.z },
          end: { x: end.x, y: end.y, z: end.z },
        });
        return { bondId: options.bondId, meshId: 0 };
      },
      drawBox(box: Box | undefined) {
        if (!box) {
          drawnBoxes.push(null);
          return;
        }
        const lengths = box.lengths();
        drawnBoxes.push(Array.from(lengths.toCopy()));
        lengths.free();
      },
    },
    async commitScene() {
      const built = materializeFrameFromScene(sceneIndex, {
        sourceFrame: system.frame,
      });
      system.updateCurrentFrame(built.frame);
    },
  } as unknown as MolvisApp;
  (app as { commandManager: CommandManager }).commandManager =
    new CommandManager(app);
  return { app, system, drawnBoxes, bondOrders, router: new RPCRouter(app) };
}

function cubicBox(edge: number) {
  return {
    h: Float64Array.from([edge, 0, 0, 0, edge, 0, 0, 0, edge]),
    origin: Float64Array.from([0, 0, 0]),
    pbc: [true, true, true] as [boolean, boolean, boolean],
  };
}

/** Edge lengths of HEAD's cell, or null when HEAD has none. */
function headLengths(system: System): number[] | null {
  const box = system.frame.box;
  if (!box) return null;
  const lengths = box.lengths();
  try {
    return Array.from(lengths.toCopy());
  } finally {
    lengths.free();
    box.free();
  }
}

describe("the box travels with the frame", () => {
  it("draw_frame makes the frame's box the scene cell and shows it", async () => {
    const { system, drawnBoxes, router } = sceneApp();
    const { payload, buffers } = withBuffers(WATER);
    const response = await router.execute(
      request("scene.draw_frame", {
        frame: { ...payload, box: cubicBox(12) },
      }),
      buffers,
    );

    expect(response.content.error).toBeUndefined();
    expect(headLengths(system)).toEqual([12, 12, 12]);
    expect(drawnBoxes).toEqual([[12, 12, 12]]);
  });

  it("undo restores the previous cell; redo brings the frame's back", async () => {
    const { app, system, router } = sceneApp();
    await router.execute(request("scene.draw_box", { box: cubicBox(5) }));
    const { payload, buffers } = withBuffers(WATER);
    await router.execute(
      request("scene.draw_frame", {
        frame: { ...payload, box: cubicBox(12) },
      }),
      buffers,
    );

    await app.commandManager.undo();
    expect(headLengths(system)).toEqual([5, 5, 5]);
    await app.commandManager.redo();
    expect(headLengths(system)).toEqual([12, 12, 12]);
  });

  it("commit keeps the drawn frame's box", async () => {
    const { system, router } = sceneApp();
    const { payload, buffers } = withBuffers(WATER);
    await router.execute(
      request("scene.draw_frame", {
        frame: { ...payload, box: cubicBox(12) },
      }),
      buffers,
    );
    await router.execute(request("scene.commit", {}));

    expect(system.frame.get("atoms").nRows).toBe(3);
    expect(headLengths(system)).toEqual([12, 12, 12]);
  });

  it("commit keeps a box set with draw_box", async () => {
    const { system, drawnBoxes, router } = sceneApp();
    const { payload, buffers } = withBuffers(WATER);
    await router.execute(
      request("scene.draw_frame", { frame: payload }),
      buffers,
    );
    const response = await router.execute(
      request("scene.draw_box", { box: cubicBox(7) }),
    );
    expect(response.content.error).toBeUndefined();
    expect(drawnBoxes).toEqual([[7, 7, 7]]);

    await router.execute(request("scene.commit", {}));
    expect(headLengths(system)).toEqual([7, 7, 7]);
  });
});

describe("scene.export_frame", () => {
  it("returns the staged scene as a wire frame plus its binary buffers", async () => {
    const { router } = sceneApp();
    const { payload, buffers } = withBuffers(WATER);
    await router.execute(
      request("scene.draw_frame", { frame: payload }),
      buffers,
    );

    const response = await router.execute(request("scene.export_frame", {}));

    expect(response.content.error).toBeUndefined();
    expect(response.buffers?.length).toBeGreaterThan(0);
    const result = response.content.result as {
      frame: { blocks: Record<string, unknown> };
    };
    expect(Object.keys(result.frame.blocks).sort()).toEqual(["atoms", "bonds"]);
  });
});
