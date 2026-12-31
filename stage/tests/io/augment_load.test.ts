import { LammpsDumpStream, XyzStream } from "@molcrafts/molvis-core/molrs";
import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import {
  BondMappingCancelledError,
  CancellationError,
  disposeLoadedFile,
  loadFileContent,
  loadFileStream,
  loadMrecSource,
  mrecFilesFromRecord,
  readFrames,
} from "../../src/io";
import { BondColumnRemapModifier } from "../../src/pipeline/bond_column_remap";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import { SceneSession, type SceneSessionHost } from "../../src/scene_session";
import { System } from "../../src/system";
import { composeSources } from "../../src/system/source_composition";
import { buildMultiDcd } from "../fixtures/dcd";
import { TINY_ZARR_FILES } from "./fixtures/tiny_zarr_files";

const spawn = rstest.hoisted(() => rstest.fn());
rstest.mock("@molcrafts/molvis-stage/worker-spawner", () => ({
  spawnTrajectoryWorker: spawn,
}));

/** Real System + pipeline + a thin SceneSession-backed host; stub the rest. */
function fakeApp(): {
  app: MolvisApp;
  system: System;
  pipeline: ModifierPipeline;
} {
  const events = new EventEmitter<MolvisEventMap>();
  const system = new System(events);
  const pipeline = new ModifierPipeline();
  const host: SceneSessionHost = {
    artist: { clear: () => {} } as SceneSessionHost["artist"],
    commandManager: {
      clearHistory: () => {},
    } as SceneSessionHost["commandManager"],
    pipeline,
    system,
    isRunning: () => true,
    setFrameIndex: () => {},
    clearLastRenderedFrame: () => {},
    renderActiveTrajectoryFrame: async () => {},
    applyPipeline: async () => null,
  };
  const session = new SceneSession(host);
  const app = {
    modifierPipeline: pipeline,
    system,
    events,
    addDataSource: (ds: unknown) => session.addDataSource(ds as never),
    replaceScene: (traj: unknown, meta?: unknown) =>
      session.replaceScene(traj as never, meta as never),
    applyPipeline: host.applyPipeline,
    world: { fit: () => {} },
    setMode: () => {},
  };
  return { app: app as unknown as MolvisApp, system, pipeline };
}

describe("loadFileContent data -> dcd augment", () => {
  it("promotes System and advances composed coords through seek", async () => {
    const data = `LAMMPS data file via molvis test

3 atoms
1 atom types

0.0 10.0 xlo xhi
0.0 10.0 ylo yhi
0.0 10.0 zlo zhi

Masses

1 12.0

Atoms # atomic

3 1 1.0 2.0 3.0
1 1 4.0 5.0 6.0
2 1 7.0 8.0 9.0
`;
    const { app, system, pipeline } = fakeApp();

    await loadFileContent(app, data, "sys.data", "lammps", "replace");
    expect(system.trajectory.indexedLength).toBe(1);

    const bytes = buildMultiDcd([0, 1, 2], { atomCount: 3, withId: false });
    await loadFileContent(app, bytes, "sys.dcd", "dcd", "augment");

    expect(system.trajectory.indexedLength).toBe(3);

    const sources = pipeline.sources().map((s) => ({
      id: s.id,
      trajectory: s.trajectory,
    }));

    const ok1 = await system.seekFrame(1);
    expect(ok1).toBe(true);
    const composed1 = await composeSources(
      sources,
      system.trajectory.currentIndex,
    );
    const x1 = composed1.get("atoms").view("x") as Float64Array;
    expect(x1?.[1]).toBeCloseTo(1, 5);

    const ok2 = await system.seekFrame(2);
    expect(ok2).toBe(true);
    const composed2 = await composeSources(
      sources,
      system.trajectory.currentIndex,
    );
    const x2 = composed2.get("atoms").view("x") as Float64Array;
    expect(x2?.[1]).toBeCloseTo(2, 5);
  });
});

const xyz = "1\nfirst\nO 0 0 0\n1\nsecond\nO 0 0 1\n";
const localBonds = `ITEM: TIMESTEP
0
ITEM: NUMBER OF ENTRIES
2
ITEM: BOX BOUNDS pp pp pp
0 10
0 10
0 10
ITEM: ENTRIES c_bond[1] c_bond[2]
1 2
2 3
`;

describe("replacing a loaded scene", () => {
  afterEach(() => {
    spawn.mockReset();
    rstest.restoreAllMocks();
    rstest.unstubAllGlobals();
  });

  for (const kind of ["stream", "mrec"]) {
    it.each([
      "empty",
      "unreadable",
      "valid",
    ])(`checks frame zero before replacing XYZ from ${kind} (%s)`, async (state) => {
      const { app } = fakeApp();
      await loadFileContent(app, xyz, "old.xyz");
      const old = app.system.trajectory;
      const lengths: MolvisEventMap["length-changed"][] = [];
      app.events.on("length-changed", (event) => lengths.push(event));
      const incoming = "1\none\nC 0 0 0\n";
      const frameCount = state === "empty" ? 0 : 1;
      const open = async () => ({
        frameCount,
        indexedLength: frameCount,
        length: frameCount,
        indexComplete: true,
      });
      const close = rstest.fn();
      rstest.stubGlobal("Worker", class {});
      spawn.mockResolvedValueOnce({
        open,
        openStore: open,
        loadFrameLatest: async () => {
          if (state === "unreadable") throw new Error("corrupt frame");
          return readFrames(incoming, "one.xyz")[0];
        },
        close,
      });
      const opening =
        kind === "stream"
          ? loadFileStream(
              app,
              new Blob(state === "empty" ? [] : [incoming]),
              "next.xyz",
              "xyz",
            )
          : loadMrecSource(
              app,
              { kind: "files", files: mrecFilesFromRecord(TINY_ZARR_FILES) },
              "next.mrec",
            );
      if (state === "valid") {
        await opening;
        expect(app.system.trajectory).not.toBe(old);
        expect(app.system.trajectory.length).toBe(1);
        expect(close).not.toHaveBeenCalled();
      } else {
        await expect(opening).rejects.toThrow();
        expect(lengths.at(-1)).toEqual({
          indexedLength: 2,
          length: 2,
          indexComplete: true,
        });
        expect(app.system.trajectory).toBe(old);
        expect(await app.system.seekFrame(1)).toBe(true);
        expect(close).toHaveBeenCalledTimes(1);
      }
      disposeLoadedFile(app);
      expect(close).toHaveBeenCalledTimes(1);
    });
  }

  it.each([
    "decode",
    "mapping",
  ])("honors abort during %s after a stream reports its first indexed frame", async (phase) => {
    const { app } = fakeApp();
    await loadFileContent(app, xyz, "old.xyz");
    const old = app.system.trajectory;
    const lengths: MolvisEventMap["length-changed"][] = [];
    app.events.on("length-changed", (event) => lengths.push(event));
    const controller = new AbortController();
    const close = rstest.fn();
    spawn.mockResolvedValueOnce({
      open: async () => ({
        indexedLength: 1,
        length: null,
        indexComplete: false,
      }),
      loadFrameLatest: async () => {
        if (phase === "decode") {
          controller.abort();
          return readFrames(xyz, "next.xyz")[0];
        }
        return readFrames(localBonds, "bonds.dump.local", "lammps-dump")[0];
      },
      cancelOpen: rstest.fn(),
      close,
    });
    await expect(
      loadFileStream(
        app,
        new Blob([phase === "decode" ? xyz : localBonds]),
        phase === "decode" ? "next.xyz" : "bonds.dump.local",
        phase === "decode" ? "xyz" : "lammps-dump",
        { signal: controller.signal },
        "replace",
        async () => {
          if (phase === "mapping") controller.abort();
          return {
            atomiSource: "c_bond[1]",
            atomjSource: "c_bond[2]",
            offset: -1,
          };
        },
      ),
    ).rejects.toBeInstanceOf(CancellationError);
    expect(lengths.at(-1)).toEqual({
      indexedLength: 2,
      length: 2,
      indexComplete: true,
    });
    expect(app.system.trajectory).toBe(old);
    expect(close).toHaveBeenCalledTimes(1);
    disposeLoadedFile(app);
  });

  it("cancelling dump local mapping frees only the incoming reader and keeps XYZ seekable", async () => {
    const { app } = fakeApp();
    await loadFileContent(app, xyz, "old.xyz");
    const oldSource = app.modifierPipeline.sources()[0];
    const replace = rstest.spyOn(app, "replaceScene");
    const oldFree = rstest.spyOn(XyzStream.prototype, "free");
    const incomingFree = rstest.spyOn(LammpsDumpStream.prototype, "free");

    await expect(
      loadFileContent(
        app,
        localBonds,
        "bonds.dump.local",
        "lammps-dump",
        "replace",
        async () => {
          // The temporary indexer has already been freed. Track the decoder.
          incomingFree.mockClear();
          return null;
        },
      ),
    ).rejects.toBeInstanceOf(BondMappingCancelledError);

    expect(replace).not.toHaveBeenCalled();
    expect(app.modifierPipeline.sources()[0]).toBe(oldSource);
    expect(incomingFree).toHaveBeenCalledTimes(1);
    expect(oldFree).not.toHaveBeenCalled();
    expect(await app.system.seekFrame(1)).toBe(true);
    disposeLoadedFile(app);
    expect(oldFree).toHaveBeenCalledTimes(1);
    expect(incomingFree).toHaveBeenCalledTimes(1);
  });

  it("a late mapping confirmation cannot replace a newer XYZ scene", async () => {
    const { app } = fakeApp();
    await expect(
      loadFileContent(
        app,
        localBonds,
        "bonds.dump.local",
        "lammps-dump",
        "replace",
        async () => {
          await loadFileContent(app, xyz, "newer.xyz");
          return {
            atomiSource: "c_bond[1]",
            atomjSource: "c_bond[2]",
            offset: -1,
          };
        },
      ),
    ).rejects.toBeInstanceOf(CancellationError);
    expect(app.system.trajectory.length).toBe(2);
    expect(await app.system.seekFrame(1)).toBe(true);
    disposeLoadedFile(app);
  });

  it("installs the confirmed mapping on the replacement source", async () => {
    const { app } = fakeApp();
    await loadFileContent(app, xyz, "old.xyz");
    const mapping = {
      atomiSource: "c_bond[1]",
      atomjSource: "c_bond[2]",
      offset: -1,
    };
    await loadFileContent(
      app,
      localBonds,
      "bonds.dump.local",
      "lammps-dump",
      "replace",
      async () => mapping,
    );
    const remap = app.modifierPipeline
      .modifiers()
      .find((m) => m instanceof BondColumnRemapModifier);
    expect(remap?.mapping).toEqual(mapping);
    expect(remap?.sourceOwnerId).toBe(app.modifierPipeline.sources()[0].id);
    expect(app.system.frame.has("bonds")).toBe(true);
    disposeLoadedFile(app);
  });

  it("restores the two-frame mrec timeline when an XYZ stream is aborted before indexing", async () => {
    const { app } = fakeApp();
    await loadMrecSource(
      app,
      { kind: "files", files: mrecFilesFromRecord(TINY_ZARR_FILES) },
      "run.mrec",
      "replace",
    );
    const lengths: MolvisEventMap["length-changed"][] = [];
    app.events.on("length-changed", (event) => lengths.push(event));
    const close = rstest.fn();
    spawn.mockResolvedValueOnce({ close });
    await expect(
      loadFileStream(
        app,
        new Blob([xyz]),
        "next.xyz",
        "xyz",
        { signal: AbortSignal.abort() },
        "replace",
      ),
    ).rejects.toBeInstanceOf(CancellationError);
    expect(close).toHaveBeenCalledTimes(1);
    expect(lengths.at(-1)).toEqual({
      indexedLength: 2,
      length: 2,
      indexComplete: true,
    });
    disposeLoadedFile(app);
  });

  it("restores a partially indexed XYZ stream after a worker rejects the mrec open", async () => {
    const { app } = fakeApp();
    const lengths: MolvisEventMap["length-changed"][] = [];
    app.events.on("length-changed", (event) => lengths.push(event));
    spawn.mockResolvedValueOnce({
      open: async () => ({
        indexedLength: 1,
        length: null,
        indexComplete: false,
      }),
      loadFrameLatest: async () => readFrames(xyz, "old.xyz")[0],
      close: rstest.fn(),
    });
    await loadFileStream(app, new Blob([xyz]), "old.xyz", "xyz", {}, "replace");
    rstest.stubGlobal("Worker", class {});
    const close = rstest.fn();
    spawn.mockResolvedValueOnce({
      openStore: async () => {
        throw new Error("bad store");
      },
      close,
    });
    const files = mrecFilesFromRecord(TINY_ZARR_FILES);
    files.delete("trajectory/zarr.json");
    await expect(
      loadMrecSource(app, { kind: "files", files }, "broken.mrec", "replace"),
    ).rejects.toThrow("bad store");
    expect(lengths.at(-1)).toEqual({
      indexedLength: 1,
      length: null,
      indexComplete: false,
    });
    expect(close).toHaveBeenCalledTimes(1);
    disposeLoadedFile(app);
  });

  it("honors an abort even if the stream finishes opening before cancellation takes effect", async () => {
    const { app } = fakeApp();
    await loadFileContent(app, xyz, "old.xyz");
    const old = app.system.trajectory;
    const controller = new AbortController();
    const lengths: MolvisEventMap["length-changed"][] = [];
    app.events.on("length-changed", (event) => lengths.push(event));
    const close = rstest.fn();
    spawn.mockResolvedValueOnce({
      open: async () => {
        controller.abort();
        return { indexedLength: 1, length: 1, indexComplete: true };
      },
      cancelOpen: rstest.fn(),
      close,
    });
    await expect(
      loadFileStream(
        app,
        new Blob([xyz]),
        "next.xyz",
        "xyz",
        { signal: controller.signal },
        "replace",
      ),
    ).rejects.toBeInstanceOf(CancellationError);
    expect(app.system.trajectory).toBe(old);
    expect(lengths.at(-1)).toEqual({
      indexedLength: 2,
      length: 2,
      indexComplete: true,
    });
    expect(close).toHaveBeenCalledTimes(1);
    disposeLoadedFile(app);
  });

  it("restores the XYZ timeline after stream progress followed by an open error", async () => {
    const { app } = fakeApp();
    await loadFileContent(app, xyz, "old.xyz");
    const lengths: MolvisEventMap["length-changed"][] = [];
    app.events.on("length-changed", (event) => lengths.push(event));
    spawn.mockResolvedValueOnce({
      open: async (
        _source: unknown,
        opts: { onProgress: (event: { framesIndexedSoFar: number }) => void },
      ) => {
        opts.onProgress({ framesIndexedSoFar: 1 });
        throw new Error("read failed");
      },
      close: rstest.fn(),
    });
    await expect(
      loadFileStream(app, new Blob([xyz]), "next.xyz", "xyz", {}, "replace"),
    ).rejects.toThrow("read failed");
    expect(lengths.at(-1)).toEqual({
      indexedLength: 2,
      length: 2,
      indexComplete: true,
    });
    disposeLoadedFile(app);
  });
});
