import { afterEach, describe, expect, it, rs } from "@rstest/core";
import {
  fingerprintFile,
  getFileIfExists,
  OpfsBlobCache,
  safeKey,
} from "../src/opfs";

// OPFS creates an empty entry immediately but publishes writes only on close.
function fakeStorage(beforeClose?: () => void) {
  const files = new Map<string, Blob>();
  const dir = {
    fail: "" as "" | "open" | "write" | "close",
    maxFiles: Infinity,
    async getDirectoryHandle() {
      return dir;
    },
    async getFileHandle(name: string, { create = false } = {}) {
      if (!files.has(name)) {
        if (!create) throw new DOMException(name, "NotFoundError");
        if (files.size >= dir.maxFiles) {
          throw new DOMException("storage full", "QuotaExceededError");
        }
        files.set(name, new Blob());
      }
      return {
        async getFile() {
          return files.get(name);
        },
        async createSyncAccessHandle() {
          return { getSize: () => files.get(name)?.size };
        },
        async createWritable() {
          if (dir.fail === "open") throw new Error("open failed");
          const chunks: BlobPart[] = [];
          return new WritableStream<Uint8Array<ArrayBuffer>>({
            write(chunk) {
              if (dir.fail === "write") throw new Error("write failed");
              chunks.push(chunk);
            },
            close() {
              beforeClose?.();
              if (dir.fail === "close") throw new Error("close failed");
              files.set(name, new Blob(chunks));
            },
          });
        },
      };
    },
    async removeEntry(name: string) {
      files.delete(name);
    },
  };
  rs.stubGlobal("navigator", { storage: { getDirectory: async () => dir } });
  return dir;
}

async function cachedText(key: string) {
  const handle = await getFileIfExists("blob", safeKey(key));
  return (await handle?.getFile())?.text();
}

afterEach(() => {
  rs.unstubAllGlobals();
});

describe("OPFS source identity", () => {
  it("reopens the right bytes after a long shared filename prefix", async () => {
    fakeStorage();
    const prefix = "軌跡".repeat(32);
    const a = new File(["one"], `${prefix}-a.xyz`, { lastModified: 123 });
    const b = new File(["two"], `${prefix}-b.xyz`, { lastModified: 123 });
    const first = fingerprintFile(a, "xyz");
    const second = fingerprintFile(b, "xyz");
    expect(first).not.toBe(second);
    expect(`${safeKey(first)}.molidx`.length).toBeLessThanOrEqual(255);
    await OpfsBlobCache.set(first, a);
    expect(await OpfsBlobCache.has(second)).toBe(false);
    await OpfsBlobCache.set(second, b);
    const reopened = new File([a], a.name, { lastModified: a.lastModified });
    expect(fingerprintFile(reopened, "xyz")).toBe(first);
    expect(await cachedText(first)).toBe("one");
    expect(await cachedText(second)).toBe("two");
  });

  it("distinguishes metadata and reader kinds even after key sanitization", () => {
    const file = new File(["a"], "run.xyz", { lastModified: 123 });
    const key = safeKey(fingerprintFile(file, "reader/a"));
    expect(safeKey(fingerprintFile(file, "reader_a"))).not.toBe(key);
    for (const other of [
      new File(["ab"], file.name, { lastModified: 123 }),
      new File(["a"], file.name, { lastModified: 124 }),
    ]) {
      expect(safeKey(fingerprintFile(other, "reader/a"))).not.toBe(key);
    }
  });
});

describe("OpfsBlobCache.set", () => {
  it("leaves a miss even if OPFS refuses to remove the failed first write", async () => {
    const dir = fakeStorage();
    const remove = dir.removeEntry;
    dir.removeEntry = async () => {
      throw new DOMException("entry in use", "InvalidModificationError");
    };
    dir.fail = "open";
    await expect(OpfsBlobCache.set("key", new Blob(["data"]))).rejects.toThrow(
      "open failed",
    );

    dir.removeEntry = remove;
    dir.fail = "";
    expect([
      await OpfsBlobCache.has("key"),
      await OpfsBlobCache.openSync("key"),
    ]).toEqual([false, null]);
    await OpfsBlobCache.set("key", new Blob(["retry"]));
    expect(await OpfsBlobCache.has("key")).toBe(true);
    expect(await cachedText("key")).toBe("retry");
  });

  for (const data of ["trajectory", ""]) {
    it(`keeps the ${data.length}-byte commit when an overlapping write fails`, async () => {
      let closes = 0;
      fakeStorage(() => {
        if (++closes === 2) throw new Error("close failed");
      });
      const blob = new Blob([data]);
      const results = await Promise.allSettled([
        OpfsBlobCache.set("key", blob),
        OpfsBlobCache.set("key", blob),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      expect(await OpfsBlobCache.has("key")).toBe(true);
      expect(await cachedText("key")).toBe(data);
    });
  }

  for (const maxFiles of [1, 2]) {
    it(`preserves the last successful overlapping commit with a ${maxFiles}-file quota`, async () => {
      const dir = fakeStorage();
      dir.maxFiles = maxFiles;
      const first = OpfsBlobCache.set("key", new Blob(["trajectory"]));
      // Let the empty writer start now, but finish after the bytes commit.
      const empty = new Blob();
      rs.spyOn(empty, "stream").mockImplementation(
        () =>
          new ReadableStream({
            async start(controller) {
              await first;
              controller.close();
            },
          }),
      );
      const [, replacement] = await Promise.allSettled([
        first,
        OpfsBlobCache.set("key", empty),
      ]);
      await first;
      const expected = replacement.status === "fulfilled" ? "" : "trajectory";
      expect(await cachedText("key")).toBe(expected);
      expect(await OpfsBlobCache.has("key")).toBe(true);
      expect((await OpfsBlobCache.openSync("key"))?.getSize()).toBe(
        expected.length,
      );
    });
  }

  for (const phase of ["open", "write", "close"] as const) {
    it(`leaves a miss after the first ${phase} failure and allows retry`, async () => {
      const dir = fakeStorage();
      dir.fail = phase;
      const blob = new Blob(["data"]);
      await expect(OpfsBlobCache.set("key", blob)).rejects.toThrow(
        `${phase} failed`,
      );
      expect(await OpfsBlobCache.has("key")).toBe(false);
      expect(await OpfsBlobCache.openSync("key")).toBeNull();
      dir.fail = "";
      await OpfsBlobCache.set("key", blob);
      expect(await cachedText("key")).toBe("data");
    });

    it(`keeps committed bytes after a replacement ${phase} failure`, async () => {
      const dir = fakeStorage();
      await OpfsBlobCache.set("key", new Blob(["original"]));
      dir.fail = phase;
      await expect(
        OpfsBlobCache.set("key", new Blob(["replacement"])),
      ).rejects.toThrow(`${phase} failed`);
      expect(await OpfsBlobCache.has("key")).toBe(true);
      expect(await cachedText("key")).toBe("original");
    });
  }

  it("preserves a successfully cached empty blob", async () => {
    const dir = fakeStorage();
    await OpfsBlobCache.set("key", new Blob());
    dir.fail = "write";
    await expect(OpfsBlobCache.set("key", new Blob(["data"]))).rejects.toThrow(
      "write failed",
    );
    expect(await OpfsBlobCache.has("key")).toBe(true);
    expect((await OpfsBlobCache.openSync("key"))?.getSize()).toBe(0);
  });

  it("forgets an empty replacement on eviction before a failed retry", async () => {
    const dir = fakeStorage();
    await OpfsBlobCache.set("key", new Blob(["data"]));
    await OpfsBlobCache.set("key", new Blob());
    expect(await cachedText("key")).toBe("");
    await OpfsBlobCache.evict("key");
    dir.fail = "close";
    await expect(OpfsBlobCache.set("key", new Blob())).rejects.toThrow(
      "close failed",
    );
    expect(await OpfsBlobCache.has("key")).toBe(false);
    expect(await OpfsBlobCache.openSync("key")).toBeNull();
  });

  it("does not resurrect an empty entry after overlapping eviction and a failed retry", async () => {
    let eviction: Promise<void> | undefined;
    const dir = fakeStorage(() => {
      eviction = OpfsBlobCache.evict("key");
    });
    // Dispatch file lookups on the next task, allowing eviction to finish
    // between closing the data stream and publishing any additional files.
    const lookup = dir.getFileHandle;
    dir.getFileHandle = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return lookup(...args);
    };
    await OpfsBlobCache.set("key", new Blob());
    await eviction;

    // Either operation may win. A failed retry must leave that result intact.
    const wasPresent = await OpfsBlobCache.has("key");
    dir.fail = "open";
    await expect(OpfsBlobCache.set("key", new Blob(["retry"]))).rejects.toThrow(
      "open failed",
    );
    expect(await OpfsBlobCache.has("key")).toBe(wasPresent);
    expect((await OpfsBlobCache.openSync("key"))?.getSize()).toBe(
      wasPresent ? 0 : undefined,
    );
  });
});
