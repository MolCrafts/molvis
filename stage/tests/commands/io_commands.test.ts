import { CommandManager } from "@molcrafts/molvis-core/command";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { commands } from "../../src/commands/catalog";
import { BinaryResult } from "../../src/commands/registry";
import { AtomSource, BondSource } from "../../src/entity_source";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { loadBinaryTrajectory } from "../../src/io/reader";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import type { SceneIndex } from "../../src/scene_index";
import { SceneSession, type SceneSessionHost } from "../../src/scene_session";
import { System } from "../../src/system";
import { RPCRouter } from "../../src/transport/rpc/router";

const WATER_XYZ = `3
water
O 0.0 0.0 0.0
H 0.96 0.0 0.0
H -0.24 0.93 0.0
`;

/**
 * Real System + pipeline + a SceneSession-backed host, as the load tests
 * use. The scene index mirrors the current frame, as the artist's draw
 * would, so export reads what a load put on screen.
 */
function fakeApp(): { app: MolvisApp; system: System } {
  const events = new EventEmitter<MolvisEventMap>();
  const system = new System(events);
  const pipeline = new ModifierPipeline();
  const host: SceneSessionHost = {
    artist: { clear: () => {} } as SceneSessionHost["artist"],
    commandManager: new CommandManager({
      events: { emit() {} },
    }) as unknown as SceneSessionHost["commandManager"],
    pipeline,
    system,
    isRunning: () => true,
    setFrameIndex: () => {},
    clearLastRenderedFrame: () => {},
    renderActiveTrajectoryFrame: async () => {},
    applyPipeline: async () => null,
    sceneIndex: undefined as never,
    selectionManager: undefined as never,
    commitSceneBox: () => {},
    activeSelection: () => undefined,
  };
  const session = new SceneSession(host);
  const app = {
    modifierPipeline: pipeline,
    system,
    events,
    get frame() {
      return system.frame;
    },
    addDataSource: (ds: unknown) => session.addDataSource(ds as never),
    replaceScene: (traj: unknown, meta?: unknown) =>
      session.replaceScene(traj as never, meta as never),
    applyPipeline: host.applyPipeline,
    world: {
      fit: () => {},
      get sceneIndex(): SceneIndex {
        const atoms = new AtomSource();
        atoms.setFrame(system.frame);
        return {
          metaRegistry: { atoms, bonds: new BondSource() },
          markAllSaved() {},
        } as unknown as SceneIndex;
      },
    },
    setMode: () => {},
  };
  return { app: app as unknown as MolvisApp, system };
}

function request(method: string, params: Record<string, unknown>) {
  return { jsonrpc: "2.0", id: 1, method, params };
}

describe("scene.load_file", () => {
  it("loads XYZ text and reports the frame and atom counts", async () => {
    const { app, system } = fakeApp();
    const reply = await commands.execute("scene.load_file", app, {
      filename: "water.xyz",
      text: WATER_XYZ,
    });
    expect(reply).toEqual({
      success: true,
      format: "xyz",
      frames: 1,
      atoms: 3,
    });
    expect(system.frame?.get("atoms").nRows).toBe(3);
  });

  it("reads a text format's UTF-8 bytes from buffer 0", async () => {
    const { app } = fakeApp();
    const bytes = new TextEncoder().encode(WATER_XYZ);
    const reply = await new RPCRouter(app).execute(
      request("scene.load_file", { filename: "water", format: "xyz" }),
      [new DataView(bytes.buffer)],
    );
    expect(reply.content.result).toMatchObject({ atoms: 3, format: "xyz" });
  });

  it.each([
    [{ filename: "water.xyz", text: WATER_XYZ, format: "nope" }, /format/],
    [{ filename: "water.xyz" }, /exactly one/],
    [{ filename: "water", text: WATER_XYZ }, /cannot infer/],
    [{ filename: "part.stl", text: "solid" }, /add_mesh_overlay/],
    [{ filename: "run.mrec", text: "" }, /mrec/],
    [{ filename: "traj.dcd", text: "x" }, /binary format/],
    [{ text: WATER_XYZ }, /filename/],
  ])("refuses %j as invalid params", async (params, message) => {
    const { app } = fakeApp();
    const reply = await new RPCRouter(app).execute(
      request("scene.load_file", params),
    );
    expect(reply.content.error?.code).toBe(-32602);
    expect(reply.content.error?.message).toMatch(message);
  });
});

describe("scene.export", () => {
  async function loadedApp(): Promise<MolvisApp> {
    const { app } = fakeApp();
    await commands.execute("scene.load_file", app, {
      filename: "water.xyz",
      text: WATER_XYZ,
    });
    return app;
  }

  it("writes the loaded scene as XYZ text", async () => {
    const app = await loadedApp();
    const reply = (await commands.execute("scene.export", app, {
      format: "xyz",
    })) as Record<string, string>;
    expect(reply.format).toBe("xyz");
    expect(reply.filename).toBe("structure.xyz");
    expect(reply.mime).toBe("chemical/x-xyz");
    const lines = reply.text.trim().split("\n");
    expect(lines[0].trim()).toBe("3");
    expect(lines.slice(2).map((l) => l.trim().split(/\s+/)[0])).toEqual([
      "O",
      "H",
      "H",
    ]);
  });

  it("returns a binary format's bytes as buffer 0", async () => {
    const app = await loadedApp();
    const reply = await commands.execute("scene.export", app, {
      format: "dcd",
    });
    expect(reply).toBeInstanceOf(BinaryResult);
    const { result, buffers } = reply as BinaryResult;
    expect(result).toEqual({
      format: "dcd",
      filename: "structure.dcd",
      mime: "application/octet-stream",
    });
    const read = loadBinaryTrajectory(new Uint8Array(buffers[0]), "out.dcd");
    try {
      expect(read.trajectory.get(0)?.get("atoms").nRows).toBe(3);
    } finally {
      read.dispose();
    }
  });

  it("refuses a format with no writer, listing the writable ones", async () => {
    const app = await loadedApp();
    const reply = await new RPCRouter(app).execute(
      request("scene.export", { format: "sdf" }),
    );
    expect(reply.content.error?.code).toBe(-32602);
    expect(reply.content.error?.message).toMatch(/pdb, xyz/);
  });
});
