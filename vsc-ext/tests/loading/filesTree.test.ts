import * as assert from "node:assert/strict";
import { listFilesTreeDirectory } from "../../src/extension/loading/filesTree";
import { IgnoreStack } from "../../src/extension/loading/gitignore";
import {
  FILE_TYPE_DIRECTORY,
  FILE_TYPE_FILE,
} from "../../src/extension/loading/zarrDirectoryReaderCore";

suite("Files tree directory listing", () => {
  test("finds a structure after thousands of unrelated files", () => {
    const entries = Array.from({ length: 5000 }, (_, i): [string, number] => [
      `${i}.log`,
      FILE_TYPE_FILE,
    ]);
    entries.push(["a.pdb", FILE_TYPE_FILE]);
    assert.deepEqual(listFilesTreeDirectory(entries, IgnoreStack.empty(), ""), {
      dirs: [],
      files: ["a.pdb"],
      hidden: 0,
    });
  });

  test("limits sorted molecular leaves independently of folders and ignored names", () => {
    const names = Array.from(
      { length: 2000 },
      (_, i) => `frame-${String(i).padStart(4, "0")}.xyz`,
    );
    const entries: [string, number][] = [
      ["trajectories", FILE_TYPE_DIRECTORY],
      ["node_modules", FILE_TYPE_DIRECTORY],
      ["cache", FILE_TYPE_DIRECTORY],
      ["discard.pdb", FILE_TYPE_FILE],
      ...names
        .map((name): [string, number] => [name, FILE_TYPE_FILE])
        .reverse(),
      ["analysis", FILE_TYPE_DIRECTORY],
    ];
    const ignores = IgnoreStack.empty().extend("run", "discard.pdb\ncache/");
    const dirs = ["analysis", "trajectories"];
    assert.deepEqual(listFilesTreeDirectory(entries, ignores, "run"), {
      dirs,
      files: names,
      hidden: 0,
    });

    entries.push(["a.mrec", FILE_TYPE_DIRECTORY], ["b.pdb", FILE_TYPE_FILE]);
    assert.deepEqual(listFilesTreeDirectory(entries, ignores, "run"), {
      dirs,
      files: ["a.mrec", "b.pdb", ...names.slice(0, 1998)],
      hidden: 2,
    });
  });

  test("orders equivalent names independently of filesystem order", () => {
    const entries: [string, number][] = [
      ["é.xyz", FILE_TYPE_FILE],
      ["e\u0301.xyz", FILE_TYPE_FILE],
    ];
    const ignores = IgnoreStack.empty();
    const first = listFilesTreeDirectory(entries, ignores, "");
    assert.deepEqual(
      listFilesTreeDirectory(entries.reverse(), ignores, ""),
      first,
    );
  });
});
