import * as assert from "assert";
import type { OpenDialogOptions, Uri } from "vscode";
import { showStructureDialog } from "../../src/extension/loading/structureDialog";
import {
  FILE_TYPE_DIRECTORY,
  FILE_TYPE_FILE,
  FILE_TYPE_SYMLINK,
} from "../../src/extension/loading/zarrDirectoryReaderCore";

const filters = { All: ["pdb"] };

async function pick(
  platform: NodeJS.Platform,
  choice: "file" | "folder" | "cancel",
  path?: string,
  type = FILE_TYPE_FILE,
) {
  const dialogs: OpenDialogOptions[] = [];
  const warnings: string[] = [];
  const uri = path ? ({ path, fsPath: path } as Uri) : undefined;
  const result = await showStructureDialog(
    platform,
    {
      async showQuickPick(items) {
        assert.notStrictEqual(platform, "darwin");
        assert.match(items[0], /file/i);
        assert.match(items[1], /\.mrec/i);
        if (choice === "cancel") return undefined;
        return items[choice === "file" ? 0 : 1];
      },
      async showOpenDialog(options) {
        dialogs.push(options);
        return uri ? [uri] : undefined;
      },
      showWarningMessage(message) {
        warnings.push(message);
      },
    },
    { stat: async () => ({ type }) },
    filters,
  );
  return { dialogs, result, warnings };
}

suite("Open Structure", () => {
  for (const platform of ["win32", "linux"] as const) {
    test(`${platform} offers a file picker first`, async () => {
      const { dialogs, result } = await pick(platform, "file", "/run/a.pdb");
      assert.strictEqual(dialogs.length, 1);
      assert.strictEqual(dialogs[0].canSelectFiles, true);
      assert.strictEqual(dialogs[0].canSelectFolders, false);
      assert.strictEqual(dialogs[0].filters, filters);
      assert.strictEqual(result?.path, "/run/a.pdb");
    });

    test(`${platform} offers a separate .mrec folder picker`, async () => {
      const { dialogs, result } = await pick(
        platform,
        "folder",
        "/run/A.MREC/",
        FILE_TYPE_DIRECTORY | FILE_TYPE_SYMLINK,
      );
      assert.strictEqual(dialogs.length, 1);
      assert.strictEqual(dialogs[0].canSelectFiles, false);
      assert.strictEqual(dialogs[0].canSelectFolders, true);
      assert.strictEqual(dialogs[0].filters, undefined);
      assert.strictEqual(result?.path, "/run/A.MREC/");
    });
  }

  test("macOS accepts a file or a store in one dialog", async () => {
    const { dialogs, result } = await pick("darwin", "file", "/run/a.mrec.zip");
    assert.strictEqual(dialogs.length, 1);
    assert.strictEqual(dialogs[0].canSelectFiles, true);
    assert.strictEqual(dialogs[0].canSelectFolders, true);
    assert.strictEqual(result?.path, "/run/a.mrec.zip");
    const store = await pick(
      "darwin",
      "folder",
      "/run/a.mrec",
      FILE_TYPE_DIRECTORY,
    );
    assert.strictEqual(store.result?.path, "/run/a.mrec");
  });

  for (const platform of ["linux", "darwin"] as const) {
    test(`${platform} names and rejects a non-store folder`, async () => {
      const { result, warnings } = await pick(
        platform,
        "folder",
        "/run/a.mrec/frames",
        FILE_TYPE_DIRECTORY,
      );
      assert.strictEqual(result, undefined);
      assert.match(warnings[0], /frames/);
      assert.match(warnings[0], /\.mrec/);
    });
  }

  test("cancelling the choice or the native dialog stops silently", async () => {
    for (const choice of ["cancel", "file", "folder"] as const) {
      const { dialogs, result, warnings } = await pick("linux", choice);
      assert.strictEqual(dialogs.length, choice === "cancel" ? 0 : 1);
      assert.strictEqual(result, undefined);
      assert.deepStrictEqual(warnings, []);
    }
  });
});
