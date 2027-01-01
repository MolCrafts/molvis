import * as assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import type * as vscode from "vscode";

const cap = 512 * 1024 * 1024;
const bytes = new TextEncoder().encode(
  "1\nframe 1\nHe 0 0 0\n1\nframe 2\nHe 0 0 1\n",
);

// The extension host supplies vscode at runtime. Substitute just its file
// provider while loading the real loader and Stage format registry in Node.
export const workspace = {
  fs: {} as Pick<vscode.FileSystem, "stat" | "readFile">,
};
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "vscode") {
      return { url: pathToFileURL(__filename).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
// Keep this provider local even when activation uses the same loader in Mocha.
const loaderPath = require.resolve(
  "../../src/extension/loading/molecularFileLoader",
);
const cachedLoader = require.cache[loaderPath];
let MolecularFileLoader: typeof import("../../src/extension/loading/molecularFileLoader").MolecularFileLoader;
try {
  delete require.cache[loaderPath];
  ({ MolecularFileLoader } = require(loaderPath));
} finally {
  hooks.deregister();
  if (cachedLoader) require.cache[loaderPath] = cachedLoader;
  else delete require.cache[loaderPath];
}

function provider(path: string, size: number, scheme = "memfs") {
  const uri = { scheme, path, fsPath: path } as vscode.Uri;
  const calls: string[] = [];
  workspace.fs = {
    async stat(source) {
      assert.equal(source, uri);
      calls.push("stat");
      return { size, type: 1, mtime: 42, ctime: 0 };
    },
    async readFile(source) {
      assert.equal(source, uri);
      calls.push("readFile");
      return bytes;
    },
  };
  return { uri, calls };
}

suite("MolecularFileLoader", () => {
  const loader = new MolecularFileLoader();

  for (const [path, size, format] of [
    ["/run.xtc", cap, undefined],
    ["/run.out", cap + 1, "lammps-dump"],
  ] as const) {
    test(`refuses a virtual trajectory of ${size} bytes before readFile`, async () => {
      const { uri, calls } = provider(path, size);
      await assert.rejects(loader.load(uri, format), /whole file.*range/i);
      assert.deepEqual(calls, ["stat"]);
    });
  }

  for (const [size, stream] of [
    [bytes.length, false],
    [cap - 1, true],
  ] as const) {
    test(`reads a virtual trajectory of ${size} bytes once`, async () => {
      const { uri, calls } = provider("/run.xyz", size);
      const loaded = await loader.load(uri);
      assert.deepEqual(calls, ["stat", "readFile"]);
      assert.equal(loaded.openUri, undefined);
      assert.equal(loaded.payload, bytes);
      assert.equal(loaded.stream, stream);
    });
  }

  test("opens a file trajectory at the cap by range", async () => {
    const { uri, calls } = provider("/run.dump", cap, "file");
    const loaded = await loader.load(uri);
    assert.deepEqual(calls, ["stat"]);
    assert.deepEqual(loaded.openUri, { size: cap, mtime: 42 });
  });

  test("reads a large one-frame structure on a virtual provider", async () => {
    const { uri, calls } = provider("/system.data", cap + 1);
    const loaded = await loader.load(uri);
    assert.deepEqual(calls, ["stat", "readFile"]);
    assert.equal(loaded.payload, bytes);
    assert.equal(loaded.stream, false);
  });
});
