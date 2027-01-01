import { CommandManager } from "@molcrafts/molvis-core/command";
import { Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "./setup_wasm";
import type { MolvisApp } from "../src/app";
import { AtomSource, BondSource } from "../src/entity_source";
import type { BackendStateSync } from "../src/events";
import {
  DATA_SOURCE_CATEGORY,
  FileDataSource,
} from "../src/pipeline/data_source";
import { primaryDataSource } from "../src/pipeline/empty_scene";
import { MeshOverlayModifier } from "../src/pipeline/mesh_overlay";
import { ModifierPipeline } from "../src/pipeline/pipeline";
import { Session } from "../src/pipeline/session";
import { SceneSession, type SceneSessionHost } from "../src/scene_session";
import { System } from "../src/system";
import { Trajectory } from "../src/system/trajectory";
import { applyBackendState } from "../src/transport/state_sync";

/** Host stub: enough for replaceScene without Babylon / artist. */
function hostStub(): {
  host: SceneSessionHost;
  system: System;
  pipeline: ModifierPipeline;
} {
  const system = new System();
  const pipeline = new ModifierPipeline();
  const host: SceneSessionHost = {
    artist: { clear: () => {} } as SceneSessionHost["artist"],
    commandManager: new CommandManager({
      events: { emit() {} },
    }) as unknown as SceneSessionHost["commandManager"],
    pipeline,
    system,
    isRunning: () => false,
    setFrameIndex: () => {},
    clearLastRenderedFrame: () => {},
    renderActiveTrajectoryFrame: async () => {},
    applyPipeline: async () => null,
    sceneIndex: {
      metaRegistry: { atoms: new AtomSource(), bonds: new BondSource() },
      markAllSaved() {},
    } as unknown as SceneSessionHost["sceneIndex"],
    selectionManager: {
      getSelectedAtomIds: () => [],
      getSelectedBondIds: () => [],
      apply() {},
    } as unknown as SceneSessionHost["selectionManager"],
    commitSceneBox: () => {},
    activeSelection: () => undefined,
  };
  return { host, system, pipeline };
}

function oneOxygenFrame(): Frame {
  const frame = new Frame();
  const atoms = frame.createBlock("atoms");
  atoms.set("x", new Float64Array([0]));
  atoms.set("y", new Float64Array([0]));
  atoms.set("z", new Float64Array([0]));
  atoms.set("element", ["O"]);
  return frame;
}

describe("controller reconnect", () => {
  it("keeps the session for follow-up RPCs and draws frames without a source row", async () => {
    const { host, pipeline } = hostStub();
    const scene = new SceneSession(host);
    const session = new Session("session", "ws://x", () => {});
    pipeline.setSession(session);
    const app = {
      modifierPipeline: pipeline,
      setTrajectory: scene.replaceScene.bind(scene),
      applyPipeline: host.applyPipeline,
      world: { fit: () => {} },
    } as never;
    await applyBackendState(app, {
      pipeline: [],
      frames: [oneOxygenFrame()],
      boxes: [undefined],
    });
    expect(pipeline.session()).toBe(session);
    expect(pipeline.sources()).toHaveLength(1);
    expect(pipeline.modifiers().map((m) => m.name)).toContain("Particles");
  });
});

describe("SceneSession.replaceScene", () => {
  it("auto-attaches Particles on replaceScene (file load / set_trajectory)", async () => {
    // Load paths still replace the primary source; they must attach Draws so
    // the loaded trajectory paints. RPC draw_frame is append-only and does
    // not go through replaceScene.
    const { host, pipeline } = hostStub();
    const session = new SceneSession(host);

    await session.replaceScene(new Trajectory([oneOxygenFrame()]), {
      sourceType: "backend",
      filename: "backend",
    });

    const names = pipeline.getEntries().map((m) => m.name);
    expect(names).toContain("Particles");
    expect(
      pipeline.getEntries().filter((m) => m.name === "Particles"),
    ).toHaveLength(1);
  });

  it("attaches nothing drawable for an empty frame", async () => {
    const { host, pipeline } = hostStub();
    const session = new SceneSession(host);

    await session.replaceScene(new Trajectory([new Frame()]), {
      sourceType: "empty",
      filename: "",
    });

    expect(pipeline.getEntries().map((m) => m.name)).not.toContain("Particles");
  });

  it("keeps Mesh overlays when replacing molecular data", async () => {
    const { host, pipeline } = hostStub();
    const session = new SceneSession(host);
    const mesh = new MeshOverlayModifier();
    mesh.setMesh(
      {
        positions: new Float32Array(9),
        indices: new Uint32Array([0, 1, 2]),
        normals: new Float32Array(9),
      },
      "cavity.stl",
    );
    pipeline.addModifier(mesh);

    await session.replaceScene(new Trajectory([oneOxygenFrame()]), {
      filename: "sys.data",
    });

    expect(
      pipeline.modifiers().some((m) => m instanceof MeshOverlayModifier),
    ).toBe(true);
    expect(pipeline.meshOverlayCount()).toBe(1);
  });
});

describe("SceneSession.addDataSource", () => {
  it("promotes System to the longer trajectory when stacking DCD onto a structure", async () => {
    const { host, system } = hostStub();
    const session = new SceneSession(host);
    const structure = new Trajectory([oneOxygenFrame()]);
    const frames = [oneOxygenFrame(), oneOxygenFrame(), oneOxygenFrame()];
    const traj = new Trajectory(frames);

    await session.replaceScene(structure, { filename: "sys.data" });
    expect(system.trajectory.indexedLength).toBe(1);

    await session.addDataSource(
      new FileDataSource(traj, { filename: "sys.dcd" }),
    );
    expect(system.trajectory).toBe(traj);
    expect(system.trajectory.indexedLength).toBe(3);
  });
});

describe("SceneSession.appendFrame", () => {
  it("installs a trajectory source on the first append to an empty scene", async () => {
    // Boot is empty pipeline — first append installs a File Loader.
    const { host, pipeline, system } = hostStub();
    const session = new SceneSession(host);
    session.bootstrapEmptyPrimary();

    const result = await session.appendFrame(oneOxygenFrame(), undefined, {
      sourceType: "backend",
      filename: "backend",
    });

    expect(result).toEqual({ index: 0, installedScene: true });
    const primary = pipeline
      .getEntries()
      .find((m) => m instanceof FileDataSource);
    expect(primary).toBeDefined();
    expect((primary as FileDataSource).trajectory).toBe(system.trajectory);
  });

  it("grows the installed source on later appends", async () => {
    const { host, pipeline, system } = hostStub();
    const session = new SceneSession(host);
    session.bootstrapEmptyPrimary();

    await session.appendFrame(oneOxygenFrame());
    const second = await session.appendFrame(oneOxygenFrame());
    const third = await session.appendFrame(oneOxygenFrame());

    expect(second).toEqual({ index: 1, installedScene: false });
    expect(third).toEqual({ index: 2, installedScene: false });
    expect(system.trajectory.length).toBe(3);
    expect(
      pipeline.getEntries().filter((m) => m instanceof FileDataSource),
    ).toHaveLength(1);
  });

  it("grows the source the pipeline actually reads, not a detached copy", async () => {
    // The DataSource and System share one Trajectory instance. If
    // append ever wrote to a different object the timeline would advance
    // while the composition head kept replaying the first frame.
    const { host, pipeline } = hostStub();
    const session = new SceneSession(host);
    session.bootstrapEmptyPrimary();

    await session.appendFrame(oneOxygenFrame());
    await session.appendFrame(oneOxygenFrame());

    const primary = pipeline
      .getEntries()
      .find((m): m is FileDataSource => m instanceof FileDataSource);
    expect(primary?.frameCount).toBe(2);
  });

  it("appends onto a scene that arrived via replaceScene", async () => {
    const { host, system } = hostStub();
    const session = new SceneSession(host);

    await session.replaceScene(new Trajectory([oneOxygenFrame()]), {
      sourceType: "backend",
      filename: "backend",
    });
    const result = await session.appendFrame(oneOxygenFrame());

    expect(result).toEqual({ index: 1, installedScene: false });
    expect(system.trajectory.length).toBe(2);
  });

  it("leaves the playhead where it was", async () => {
    // A user parked on an earlier frame must not be yanked forward by
    // arriving data; following the tail is the caller's explicit seek.
    const { host, system } = hostStub();
    const session = new SceneSession(host);
    session.bootstrapEmptyPrimary();

    await session.appendFrame(oneOxygenFrame());
    await session.appendFrame(oneOxygenFrame());
    await session.appendFrame(oneOxygenFrame());

    expect(system.trajectory.currentIndex).toBe(0);
  });

  it("attaches Draw modifiers once, not per appended frame", async () => {
    const { host, pipeline } = hostStub();
    const session = new SceneSession(host);
    session.bootstrapEmptyPrimary();

    await session.appendFrame(oneOxygenFrame());
    await session.appendFrame(oneOxygenFrame());
    await session.appendFrame(oneOxygenFrame());

    expect(
      pipeline.getEntries().filter((m) => m.name === "Particles"),
    ).toHaveLength(1);
  });
});

describe("SceneSession replacement ownership", () => {
  it("does not install an older source after a newer scene has loaded", async () => {
    const { host, system, pipeline } = hostStub();
    const session = new SceneSession(host);
    let resolve!: (frame: Frame) => void;
    const waiting = new Promise<Frame>((done) => {
      resolve = done;
    });
    const old = Trajectory.fromAsyncProvider({ length: 1, get: () => waiting });
    const pending = session.replaceScene(old);
    const newest = new Trajectory([oneOxygenFrame()]);
    await session.replaceScene(newest);
    resolve(new Frame());
    await pending;
    expect(system.trajectory).toBe(newest);
    expect(pipeline.sources()).toHaveLength(1);
    expect(pipeline.sources()[0].trajectory).toBe(newest);
    expect(system.frame).toBe(newest.currentFrame);
  });

  it("does not resurrect sources after a hard reset", async () => {
    const { host, system, pipeline } = hostStub();
    const session = new SceneSession(host);
    let resolve!: (frame: Frame) => void;
    const waiting = new Promise<Frame>((done) => {
      resolve = done;
    });
    const pending = session.replaceScene(
      Trajectory.fromAsyncProvider({ length: 1, get: () => waiting }),
    );
    session.bootstrapEmptyPrimary();
    const empty = system.frame;
    resolve(oneOxygenFrame());
    await pending;
    expect(pipeline.sources()).toHaveLength(0);
    expect(system.frame).toBe(empty);
  });
});

describe("SceneSession preload ownership", () => {
  it("does not auto-attach or report an obsolete preload failure after reset", async () => {
    const { host, pipeline } = hostStub();
    const session = new SceneSession(host);
    let entered!: () => void;
    const started = new Promise<void>((done) => {
      entered = done;
    });
    let reject!: (error: Error) => void;
    const waiting = new Promise<void>((_, fail) => {
      reject = fail;
    });
    const addSource = pipeline.addSource.bind(pipeline);
    pipeline.addSource = (source) => {
      source.preload = async () => {
        entered();
        await waiting;
      };
      return addSource(source);
    };
    const pending = session.replaceScene(new Trajectory([oneOxygenFrame()]));
    await started;
    session.bootstrapEmptyPrimary();
    reject(new Error("disposed source"));
    await expect(pending).resolves.toBeUndefined();
    expect(pipeline.sources()).toHaveLength(0);
    expect(pipeline.modifiers()).toHaveLength(0);
  });

  it("does not attach a source removed while its preload was pending", async () => {
    const { host, pipeline } = hostStub();
    const session = new SceneSession(host);
    const source = new FileDataSource(new Trajectory([oneOxygenFrame()]));
    let resolve!: () => void;
    const waiting = new Promise<void>((done) => {
      resolve = done;
    });
    source.preload = () => waiting;
    const pending = session.addDataSource(source);
    await session.removeDataSource(source.id);
    resolve();
    await pending;
    expect(pipeline.sources()).toHaveLength(0);
    expect(pipeline.modifiers()).toHaveLength(0);
  });
});

describe("SceneSession.commitScene", () => {
  it("ends the undo history whose commands address pre-commit atom ids", async () => {
    const { host, system } = hostStub();
    system.updateCurrentFrame(new Frame());
    // Atoms 0 and 2 are in the edit pool (atom 1 was deleted): commit packs
    // id 2 into row 1, so a command still holding id 2 would hit nothing.
    const atoms = host.sceneIndex.metaRegistry.atoms;
    for (const [atomId, x] of [
      [0, 0],
      [2, 1.5],
    ]) {
      atoms.setEdit(atomId, {
        type: "atom",
        atomId,
        element: "C",
        position: { x, y: 0, z: 0 },
      });
    }
    const history = new CommandManager({ events: { emit() {} } });
    const session = new SceneSession({
      ...host,
      commandManager: history as unknown as SceneSessionHost["commandManager"],
    });
    history.execute({ do() {}, undo() {} });

    await session.commitScene();

    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(false);
  });
});

/**
 * A page that already shows a structure and is connected to a controller —
 * the state in which the controller's scene is applied over the local one.
 */
async function connectedSceneWithStructure(): Promise<{
  app: MolvisApp;
  scene: SceneSession;
  system: System;
  pipeline: ModifierPipeline;
  disconnects: () => number;
}> {
  const { host, system, pipeline } = hostStub();
  const scene = new SceneSession(host);
  await scene.replaceScene(new Trajectory([oneOxygenFrame()]), {
    sourceType: "file",
    filename: "local.pdb",
  });
  let disconnected = 0;
  pipeline.setSession(
    new Session("session", "ws://controller", () => disconnected++, {
      label: "peptides",
    }),
  );
  const app = {
    modifierPipeline: pipeline,
    system,
    setTrajectory: (
      t: Trajectory,
      meta: Parameters<SceneSession["replaceScene"]>[1],
    ) => scene.replaceScene(t, meta),
    addDataSource: (ds: Parameters<SceneSession["addDataSource"]>[0]) =>
      scene.addDataSource(ds),
    applyPipeline: async () => null,
    world: { fit() {} },
  } as unknown as MolvisApp;
  return { app, scene, system, pipeline, disconnects: () => disconnected };
}

function controllerState(withFrames: boolean): BackendStateSync {
  return {
    pipeline: [
      {
        id: "controller-ds",
        name: "File Loader",
        category: DATA_SOURCE_CATEGORY,
        capabilities: [],
        enabled: true,
        selection_scope_id: null,
        source_owner_id: null,
        kind: "file",
      },
    ],
    frames: withFrames ? [oneOxygenFrame()] : [],
    boxes: withFrames ? [undefined] : [],
  };
}

describe("applyBackendState over a loaded scene", () => {
  it("names unnamed frames after the session that sent them", async () => {
    const { app, pipeline } = await connectedSceneWithStructure();

    await applyBackendState(app, controllerState(true));

    expect(primaryDataSource(pipeline)?.filename).toBe("peptides");
  });

  for (const withFrames of [true, false]) {
    const label = withFrames ? "with frames" : "without frames";

    it(`never leaves system.frame pointing at a freed Frame (${label})`, async () => {
      // The page re-renders while the apply is in flight and reads
      // system.frame (command availability in the header). Freeing the
      // pipeline's frames before System lets go of them crashed the whole
      // workbench with "null pointer passed to rust".
      const { app, system } = await connectedSceneWithStructure();

      const applying = applyBackendState(app, controllerState(withFrames));
      const readDuringApply = () => system.frame.has("atoms");
      expect(readDuringApply).not.toThrow();
      await applying;
      expect(readDuringApply).not.toThrow();
    });

    it(`keeps the controller connection (${label})`, async () => {
      // The Session row is the socket that delivered the state; removing it
      // disconnects the controller mid-apply.
      const { app, pipeline, disconnects } =
        await connectedSceneWithStructure();

      await applyBackendState(app, controllerState(withFrames));

      expect(pipeline.session()?.address).toBe("ws://controller");
      expect(disconnects()).toBe(0);
    });
  }

  it("installs frames sent without a DataSource row, with their draws", async () => {
    // A controller that pushed with fire-and-forget set_trajectory never read
    // the pipeline back: its snapshot is frames and an empty pipeline. The
    // frames are still the scene; dropping them left an empty pipeline.
    const { app, system, pipeline } = await connectedSceneWithStructure();

    await applyBackendState(app, {
      pipeline: [],
      frames: [oneOxygenFrame()],
      boxes: [undefined],
    });

    expect(pipeline.sources()).toHaveLength(1);
    expect(pipeline.getEntries().map((m) => m.name)).toContain("Particles");
    expect(system.frame.get("atoms").nRows).toBe(1);
  });

  it("shows the controller's structure afterwards", async () => {
    const { app, system } = await connectedSceneWithStructure();

    await applyBackendState(app, controllerState(true));

    expect(system.frame.get("atoms").nRows).toBe(1);
  });
});

describe("emptying a connected scene", () => {
  it("keeps the controller connected when its last source is removed", async () => {
    // Removing the last source empties the scene; the Session row is the
    // controller's socket, and removing it would disconnect the controller.
    const { scene, pipeline, disconnects } =
      await connectedSceneWithStructure();
    const [source] = pipeline.sources();

    await scene.removeDataSource(source.id);

    expect(pipeline.sources()).toHaveLength(0);
    expect(pipeline.session()?.address).toBe("ws://controller");
    expect(disconnects()).toBe(0);
  });
});

describe("grouped sources", () => {
  function runs(session: SceneSession) {
    const make = (filename: string, frames: number, enabled: boolean) =>
      new FileDataSource(
        new Trajectory(Array.from({ length: frames }, oneOxygenFrame)),
        { filename, group: "runs", enabled },
      );
    const a = make("a", 1, true);
    const b = make("b", 3, false);
    return session
      .addDataSource(a)
      .then(() => session.addDataSource(b))
      .then(() => ({ a, b }));
  }

  it("enabling one disables the others and moves the timeline to it", async () => {
    const { host, system } = hostStub();
    const session = new SceneSession(host);
    const { a, b } = await runs(session);
    // A disabled source does not take the timeline, however long it is.
    expect(system.trajectory).toBe(a.trajectory);

    await session.editPipeline(() => session.switchSource(b, true));
    expect([a.enabled, b.enabled]).toEqual([false, true]);
    expect(system.trajectory).toBe(b.trajectory);

    await host.commandManager.undo();
    expect([a.enabled, b.enabled]).toEqual([true, false]);
    expect(system.trajectory).toBe(a.trajectory);
  });

  it("adding an enabled source to a group disables the others", async () => {
    const { host, system } = hostStub();
    const session = new SceneSession(host);
    const { a } = await runs(session);
    const c = new FileDataSource(new Trajectory([oneOxygenFrame()]), {
      group: "runs",
    });
    await session.addDataSource(c);
    expect(a.enabled).toBe(false);
    expect(system.trajectory).toBe(c.trajectory);
  });

  it("appends to a source that is not shown without touching the timeline", async () => {
    const { host, system } = hostStub();
    const session = new SceneSession(host);
    const { a, b } = await runs(session);
    expect(session.appendToSource(b.id, oneOxygenFrame())).toEqual({
      index: 3,
      onTimeline: false,
    });
    expect(session.appendToSource(a.id, oneOxygenFrame())).toEqual({
      index: 1,
      onTimeline: true,
    });
    expect(system.trajectory.indexedLength).toBe(2);
    expect(() => session.appendToSource("nope", oneOxygenFrame())).toThrow(
      /nope/,
    );
  });
});
