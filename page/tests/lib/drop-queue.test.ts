import { setImmediate } from "node:timers/promises";
import { dropLoadMode } from "@molcrafts/molvis-stage/io/formats";
import { describe, expect, it } from "@rstest/core";
import { DropQueue } from "../../src/lib/drop-queue";
import type {
  DirectoryEntryLike,
  DirectoryHandleLike,
  FileHandleLike,
} from "../../src/lib/mrec-open";

const topology = new File(["1\nbase\nHe 0 0 0\n"], "base.xyz");
const motion = new File(["1\nt0\nHe 0 0 0\n1\nt1\nHe 1 0 0\n"], "motion.xyz");
const overlay = new File(["1\nextra\nHe 0 1 0\n"], "extra.xyz");

function unexpectedFailure(errors: unknown) {
  throw errors;
}

describe("DropQueue", () => {
  it("asks for the current mode and finishes each load before the next", async () => {
    let sources = 0;
    const events: string[] = [];
    const queue = new DropQueue(
      () => true,
      () => {
        events.push(`sources ${sources}`);
        return dropLoadMode(sources);
      },
      async (file, mode) => {
        events.push(`${mode} ${file.name}`);
        await setImmediate();
        sources++;
        events.push(`loaded ${file.name}`);
      },
      unexpectedFailure,
    );
    queue.setReady(true);
    await queue.drop([topology, motion, overlay]);
    expect(events).toEqual([
      "sources 0",
      "replace base.xyz",
      "loaded base.xyz",
      "sources 1",
      "augment motion.xyz",
      "loaded motion.xyz",
      "sources 2",
      "augment extra.xyz",
      "loaded extra.xyz",
    ]);
  });

  it("keeps drops before startup and during a load, pausing again while hidden", async () => {
    const names: string[] = [];
    const queued: string[] = [];
    let finish!: () => void;
    const first = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const queue = new DropQueue(
      () => true,
      () => "augment",
      async (file) => {
        names.push(file.name);
        if (file === topology) await first;
      },
      unexpectedFailure,
      (name) => queued.push(name),
    );
    const loading = queue.drop([topology]);
    void queue.drop([motion]);
    await setImmediate();
    expect(names).toEqual([]);
    expect(queued).toEqual(["base.xyz", "motion.xyz"]);
    queue.setReady(true);
    await setImmediate();
    expect(names).toEqual(["base.xyz"]);
    const last = queue.drop([overlay, topology]);
    queue.setReady(false);
    finish();
    await loading;
    await setImmediate();
    expect(names).toEqual(["base.xyz"]);
    queue.setReady(true);
    await last;
    expect(names).toEqual(["base.xyz", "motion.xyz", "extra.xyz", "base.xyz"]);
  });

  it("waits for the unsaved-edits answer and cancels only the current target", async () => {
    const events: string[] = [];
    let answer!: (load: boolean) => void;
    const queue = new DropQueue(
      (file) => {
        events.push(`ask ${file.name}`);
        return new Promise<boolean>((resolve) => {
          answer = resolve;
        });
      },
      () => "augment",
      async (file) => {
        events.push(`load ${file.name}`);
      },
      unexpectedFailure,
    );
    queue.setReady(true);
    const done = queue.drop([topology, motion]);
    await setImmediate();
    expect(events).toEqual(["ask base.xyz"]);
    answer(false);
    await setImmediate();
    expect(events).toEqual(["ask base.xyz", "ask motion.xyz"]);
    answer(true);
    await done;
    expect(events).toEqual([
      "ask base.xyz",
      "ask motion.xyz",
      "load motion.xyz",
    ]);
  });

  it("captures handles synchronously, keeps drop order and reports lookup and load errors after success", async () => {
    const events: string[] = [];
    const queue = new DropQueue(
      () => true,
      () => "replace",
      async (file) => {
        events.push(`load ${file.name}`);
        if (file === motion) throw "invalid frame";
      },
      (errors) => {
        for (const { name, error } of errors) events.push(`${name}: ${error}`);
      },
    );
    queue.setReady(true);
    const unreadable = new File([], "denied.xyz");
    const files = [topology, unreadable, motion];
    const items = files.map((file) => ({
      kind: "file",
      getAsFile: () => {
        events.push(`capture ${file.name}`);
        return file;
      },
      getAsFileSystemHandle: async () => ({
        kind: "file" as const,
        name: file.name,
        getFile: async () => {
          if (file === topology) await setImmediate();
          if (file === unreadable) throw new Error("access denied");
          return file;
        },
      }),
    }));
    void queue.drop(files, [
      { kind: "string", getAsFile: () => null },
      ...items,
    ]);
    expect(events).toEqual([
      "capture base.xyz",
      "capture denied.xyz",
      "capture motion.xyz",
    ]);
    await queue.drop([overlay]);
    expect(events.slice(3)).toEqual([
      "load base.xyz",
      "load motion.xyz",
      "load extra.xyz",
      "denied.xyz: Error: access denied",
      "motion.xyz: invalid frame",
    ]);
  });

  it("names failed handles and entries without a matching fallback File and continues", async () => {
    const loaded: string[] = [];
    const failed: string[] = [];
    const queue = new DropQueue(
      () => true,
      () => "replace",
      async (file) => {
        loaded.push(file.name);
      },
      (errors) => failed.push(...errors.map(({ name }) => name)),
    );
    queue.setReady(true);
    const denied: FileHandleLike = {
      kind: "file",
      name: "denied.xyz",
      async getFile() {
        throw new Error("Access denied");
      },
    };
    const store: DirectoryHandleLike = {
      kind: "directory",
      name: "run.mrec",
      async *entries() {
        yield [denied.name, denied];
      },
    };
    const legacy: DirectoryEntryLike = {
      name: "legacy.mrec",
      isDirectory: true,
      isFile: false,
      createReader: () => ({
        readEntries: (_ok, reject) => reject?.(new Error("Access denied")),
      }),
    };
    await queue.drop(
      [],
      [
        {
          kind: "file",
          getAsFile: () => null,
          getAsFileSystemHandle: async () => denied,
        },
        {
          kind: "file",
          getAsFile: () => null,
          getAsFileSystemHandle: async () => store,
        },
        { kind: "file", getAsFile: () => null, webkitGetAsEntry: () => legacy },
        { kind: "file", getAsFile: () => topology },
      ],
    );
    expect(loaded).toEqual(["base.xyz"]);
    expect(failed).toEqual(["denied.xyz", "run.mrec", "legacy.mrec"]);
  });

  it("augments an occupied scene for a single drop and preserves explicit replace opens", async () => {
    const modes: string[] = [];
    const queue = new DropQueue(
      () => true,
      () => dropLoadMode(0, 1),
      async (_file, mode) => {
        modes.push(mode);
      },
      unexpectedFailure,
    );
    queue.setReady(true);
    await queue.drop([motion]);
    await queue.open(topology);
    expect(modes).toEqual(["augment", "replace"]);
  });
});
