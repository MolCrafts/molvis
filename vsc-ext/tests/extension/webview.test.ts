import * as assert from "assert";
import type * as vscode from "vscode";
import {
  currentSourceUri,
  sendToWebview,
} from "../../src/extension/panels/webview";

suite("webview reload source", () => {
  test("file and range loads replace only their own webview's opening URI", async () => {
    const stage = { postMessage: async () => true };
    const sketch = { postMessage: async () => true };
    const initial = { path: "/old/input.xyz" } as vscode.Uri;
    const trajectory = { path: "/new/input.xtc" } as vscode.Uri;
    const molecule = { path: "/new/input.mol" } as vscode.Uri;
    assert.strictEqual(currentSourceUri(stage, initial), initial);
    assert.strictEqual(currentSourceUri(sketch), undefined);

    await sendToWebview(
      stage,
      {
        type: "openUri",
        uri: "file:///new/input.xtc",
        filename: "input.xtc",
        format: "xtc",
        size: 128,
        mtime: 1,
        mode: "augment",
      },
      trajectory,
    );
    await sendToWebview(
      sketch,
      {
        type: "loadFile",
        filename: "input.mol",
        content: new Uint8Array(),
      },
      molecule,
    );
    await sendToWebview(sketch, {
      type: "loadPhase",
      phase: "cancelled",
      filename: "unknown",
    });
    assert.strictEqual(currentSourceUri(stage, initial), trajectory);
    assert.strictEqual(currentSourceUri(sketch), molecule);
  });

  test("an STL overlay preserves the molecular reload source", async () => {
    const stage = { postMessage: async () => true };
    const load = async (filename: string, mode: "replace" | "augment") => {
      const uri = { path: `/${filename}` } as vscode.Uri;
      await sendToWebview(
        stage,
        { type: "loadFile", filename, content: new Uint8Array(), mode },
        uri,
      );
      return currentSourceUri(stage)?.path;
    };

    // A mesh can be opened by itself. Once there is molecular data, a
    // mesh adds geometry without replacing that data, regardless of mode.
    assert.deepStrictEqual(
      [
        await load("only.stl", "replace"),
        await load("frame.xyz", "replace"),
        await load("surface.stl", "augment"),
        await load("next.pdb", "replace"),
        await load("cavity.STL", "replace"),
      ],
      ["/only.stl", "/frame.xyz", "/frame.xyz", "/next.pdb", "/next.pdb"],
    );
  });

  test("a rejected delivery leaves the previous file as the reload source", async () => {
    const target = { postMessage: async () => false };
    const opening = { path: "/one/frame.xyz" } as vscode.Uri;
    await sendToWebview(
      target,
      { type: "loadFile", filename: "frame.xyz", content: "1\nHe\nHe 0 0 0\n" },
      { path: "/two/frame.xyz" } as vscode.Uri,
    );
    assert.strictEqual(currentSourceUri(target, opening), opening);
  });
});
