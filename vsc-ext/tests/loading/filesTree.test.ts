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
      pages: [],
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
      pages: [],
    });

    entries.push(["a.mrec", FILE_TYPE_DIRECTORY], ["b.pdb", FILE_TYPE_FILE]);
    assert.deepEqual(listFilesTreeDirectory(entries, ignores, "run"), {
      dirs,
      files: ["a.mrec", "b.pdb", ...names.slice(0, 1998)],
      hidden: 2,
      pages: [{ start: 2000, names: names.slice(1998) }],
    });
  });

  test("ignored stores do not consume a file slot or inflate the hidden count", () => {
    const entries = Array.from({ length: 1998 }, (_, i): [string, number] => [
      `frame-${i}.pdb`,
      FILE_TYPE_FILE,
    ]);
    entries.push(
      ["a.mrec", FILE_TYPE_DIRECTORY],
      ["z.mrec", FILE_TYPE_DIRECTORY],
      ["keep.mrec", FILE_TYPE_DIRECTORY],
      ["packed.mrec.zip", FILE_TYPE_FILE],
    );
    const ignores = IgnoreStack.empty()
      .extend("", "a.mrec\nrun/z.mrec/\nkeep.mrec/\npacked.mrec.zip/")
      .extend("run", "!keep.mrec/");
    const exact = listFilesTreeDirectory(entries, ignores, "run");
    entries.push(["last.xyz", FILE_TYPE_FILE]);
    const over = listFilesTreeDirectory(entries, ignores, "run");

    assert.deepEqual([exact.hidden, over.hidden], [0, 1]);
    assert.equal(exact.files.length, 2000);
    assert.deepEqual(exact.files.slice(-2), ["keep.mrec", "packed.mrec.zip"]);
    assert.deepEqual(over.files.slice(-2), ["keep.mrec", "last.xyz"]);
    assert.deepEqual(over.pages, [{ start: 2000, names: ["packed.mrec.zip"] }]);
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
