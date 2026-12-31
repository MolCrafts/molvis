import * as assert from "assert";
import { resolveActiveUri } from "../../src/extension/loading/activeUri";

suite("resolveActiveUri", () => {
  test("opens without a file for unrelated editors or no editor", () => {
    assert.strictEqual(resolveActiveUri(), undefined);
    for (const fsPath of [
      "/project/README.md",
      "/project/main.ts",
      "Untitled-1",
    ]) {
      assert.strictEqual(resolveActiveUri(undefined, { fsPath }), undefined);
    }
  });

  test("keeps the active molecular URI including VASP names and record stores", () => {
    for (const fsPath of [
      "/project/a.pdb",
      "/project/POSCAR_1",
      "/runs/sample.mrec",
      "/runs/sample.mrec/zarr.json",
    ]) {
      const active = { fsPath, scheme: "vscode-remote" };
      assert.strictEqual(resolveActiveUri(undefined, active), active);
    }
  });

  test("an explicit unknown format wins over the active molecular file", () => {
    const explicit = { fsPath: "/project/coordinates.unknown" };
    const active = { fsPath: "/project/a.pdb" };
    assert.strictEqual(resolveActiveUri(explicit, active), explicit);
  });
});
