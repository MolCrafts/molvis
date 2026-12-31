import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { disposeLoadedFile, loadFileContent } from "../../src/io";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import { SceneSession, type SceneSessionHost } from "../../src/scene_session";
import { System } from "../../src/system";
import { composeSources } from "../../src/system/source_composition";
import { buildMultiDcd } from "../fixtures/dcd";

/** Real System + pipeline + a thin SceneSession-backed host; stub the rest. */
function fakeApp(): {
  app: unknown;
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
  return { app, system, pipeline };
}

describe("loadFileContent gzip", () => {
  const xyz =
    "2\nframe 0\nH 0 1 2\nHe 3 4 5\n2\nframe 1\nH 6 7 8\nHe 9 10 11\n";

  for (const ext of ["xyz", "dcd"]) {
    it(`loads the same frames from plain and compressed ${ext}`, async () => {
      const { app, system, pipeline } = fakeApp();
      const content = ext === "xyz" ? xyz : buildMultiDcd([3, 7]);
      const filename = `run.${ext}`;
      const frames = () =>
        Array.from({ length: system.trajectory.indexedLength }, (_, i) => {
          const atoms = system.trajectory.get(i)!.get("atoms");
          return Object.fromEntries(
            atoms.keys().map((k) => [k, atoms.copy(k)]),
          );
        });

      try {
        await loadFileContent(app as MolvisApp, content, filename);
        const expected = frames();
        expect(expected).toHaveLength(2);
        await loadFileContent(
          app as MolvisApp,
          gzipSync(content),
          `${filename}.gz`,
        );
        expect(frames()).toEqual(expected);
        expect(pipeline.sources()[0].filename).toBe(`${filename}.gz`);
      } finally {
        disposeLoadedFile(app as MolvisApp);
      }
    });

    it(`loads all gzip members of a ${ext} trajectory only after validating each one`, async () => {
      const { app, system, pipeline } = fakeApp();
      const filename = `parts.${ext}.gz`;
      const bytes = ext === "xyz" ? Buffer.from(xyz) : buildMultiDcd([3, 7]);
      // Like gzip -c frame0.xyz frame1.xyz > parts.xyz.gz. Binary chunks
      // may split anywhere, even inside a frame.
      const split =
        ext === "xyz" ? xyz.indexOf("2\nframe 1") : bytes.length - 17;
      const first = gzipSync(bytes.subarray(0, split));
      const last = gzipSync(bytes.subarray(split));
      const join = (tail: Uint8Array) => Buffer.concat([first, tail]);
      const archive = join(last);
      expect(gunzipSync(archive)).toEqual(Buffer.from(bytes));
      const corrupt = Buffer.from(last);
      corrupt[corrupt.length - 8] ^= 1;
      const frames = () =>
        Array.from({ length: system.trajectory.indexedLength }, (_, i) => {
          const atoms = system.trajectory.get(i)!.get("atoms");
          return Array.from(atoms.copy("x") as Float64Array);
        });

      try {
        await loadFileContent(
          app as MolvisApp,
          ext === "xyz" ? xyz : bytes,
          `plain.${ext}`,
        );
        const expected = frames();
        expect(expected).toHaveLength(2);
        const trajectory = system.trajectory;
        const source = pipeline.sources()[0];
        const badTails = [last.subarray(0, -1), corrupt, Buffer.from("junk")];
        for (const tail of badTails) {
          await expect(
            loadFileContent(app as MolvisApp, join(tail), filename),
          ).rejects.toThrow(filename);
          expect(system.trajectory).toBe(trajectory);
          expect(pipeline.sources()[0]).toBe(source);
          expect(frames()).toEqual(expected);
        }
        await loadFileContent(app as MolvisApp, archive, filename);
        expect(pipeline.sources()[0].filename).toBe(filename);
        expect(frames()).toEqual(expected);
      } finally {
        disposeLoadedFile(app as MolvisApp);
      }
    });
  }

  it("rejects bad gzip data by name and keeps the active source readable", async () => {
    const { app, system, pipeline } = fakeApp();
    const compressed = gzipSync(xyz);
    const corrupt = Uint8Array.from(compressed);
    corrupt[corrupt.length - 8] ^= 1; // CRC32, after the last valid frame
    try {
      await loadFileContent(app as MolvisApp, xyz, "initial.xyz");
      const trajectory = system.trajectory;
      const source = pipeline.sources()[0];
      for (const content of [
        compressed.subarray(0, -1),
        corrupt,
        new TextEncoder().encode(xyz),
        xyz,
      ]) {
        await expect(
          loadFileContent(app as MolvisApp, content, "broken.xyz.gz"),
        ).rejects.toThrow(/broken\.xyz\.gz/);
        expect(system.trajectory).toBe(trajectory);
        expect(pipeline.sources()[0]).toBe(source);
      }
      const x = trajectory.get(1)!.get("atoms").copy("x") as Float64Array;
      expect([...x]).toEqual([6, 9]);
    } finally {
      disposeLoadedFile(app as MolvisApp);
    }
  });
});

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

    await loadFileContent(
      app as unknown as MolvisApp,
      data,
      "sys.data",
      "lammps",
      "replace",
    );
    expect(system.trajectory.indexedLength).toBe(1);

    const bytes = buildMultiDcd([0, 1, 2], { atomCount: 3, withId: false });
    await loadFileContent(
      app as unknown as MolvisApp,
      bytes,
      "sys.dcd",
      "dcd",
      "augment",
    );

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
