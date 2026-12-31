import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { InMemoryPanelRegistry } from "../../src/extension/panels/panelRegistry";
import type { PanelHandle } from "../../src/extension/types";
import type {
  HostToWebviewMessage,
  WebviewToHostMessage,
} from "../../src/protocol";
import {
  attachSketchQuickViewHost,
  postSketchQuickViewReady,
} from "../../src/webview/attachSketchQuickViewHost";
import type { MolMoleculeData } from "../../src/webview/mol_v2000";

const mol = `CO
  MolVis

  2  1  0  0  0  0  0  0  0  0999 V2000
    0.0000    0.0000    0.0000 C   0  5
   -1.2000    0.0000    0.0000 O   0  3
  1  2  3  0  0  0  0
M  END`;

suite("Sketch Quick look", () => {
  test("replaces the board and outline on failed opens and accepts the next file", () => {
    const messages = new EventTarget();
    const send = (data: HostToWebviewMessage) =>
      messages.dispatchEvent(new MessageEvent("message", { data }));
    const posts: WebviewToHostMessage[] = [];
    const host = {
      postMessage: (message: WebviewToHostMessage) => posts.push(message),
    };
    let current: MolMoleculeData = { atoms: [], bonds: [] };
    let changed = () => {};
    const board = {
      subscribe(listener: () => void) {
        changed = listener;
        return () => {
          changed = () => {};
        };
      },
      getMoleculeData: () => current,
      loadMoleculeData(data: MolMoleculeData) {
        current = data;
        changed();
      },
      replaceSelectedAtoms() {},
    };
    const bridge = attachSketchQuickViewHost({ board }, { host, messages });
    postSketchQuickViewReady(host);
    assert.deepStrictEqual(posts, [{ type: "ready" }]);
    send({ type: "init" });

    const valid = {
      type: "loadFile",
      format: "sdf",
      filename: "co.mol",
      content: new TextEncoder().encode(mol),
    } as const;
    const failed: HostToWebviewMessage[] = [
      { ...valid, content: mol.replace("  1  2  3", "  1  2  4") },
      { ...valid, content: "" },
      { ...valid, content: {} },
      { ...valid, content: "unrecognized" },
      { ...valid, filename: "data.xyz", format: "xyz" },
      { type: "loadPhase", phase: "cancelled", filename: "missing.mol" },
      {
        type: "openUri",
        uri: "file:///big.xtc",
        filename: "big.xtc",
        format: "xtc",
        size: 20000000,
        mtime: 0,
      },
    ];
    for (const replacement of failed) {
      send(valid);
      assert.strictEqual(current.atoms[0].charge, -1);
      assert.strictEqual(current.bonds[0].order, 3);
      send(replacement);
      assert.deepStrictEqual(current, { atoms: [], bonds: [] });
      assert.deepStrictEqual(posts.at(-1), {
        type: "structureOutline",
        outline: { roots: [] },
      });
    }
    const errors = posts.filter((p) => p.type === "error");
    assert.strictEqual(errors.length, 1);
    assert.match(errors[0].detail, /order 4.*bond 1/i);
    bridge.dispose();
    send(valid);
    assert.deepStrictEqual(current, { atoms: [], bonds: [] });
  });
});

suite("Sketch host", () => {
  test("MolVis: Save reports export options and leaves edited aspirin.sdf unsaved", async () => {
    const messages = new EventTarget();
    const replies: WebviewToHostMessage[] = [];
    let drawing: MolMoleculeData = { atoms: [], bonds: [] };
    const board = {
      subscribe: () => () => {},
      getMoleculeData: () => drawing,
      replaceSelectedAtoms: () => {},
      loadMoleculeData(data: MolMoleculeData) {
        drawing = data;
      },
    };
    const bridge = attachSketchQuickViewHost(
      { board },
      {
        messages,
        host: { postMessage: (message) => replies.push(message) },
      },
    );
    const registry = new InMemoryPanelRegistry();
    const webview: Pick<PanelHandle["webview"], "postMessage"> = {
      async postMessage(data: unknown) {
        return messages.dispatchEvent(new MessageEvent("message", { data }));
      },
    };
    registry.register(
      {
        active: true,
        visible: true,
        webview: webview as PanelHandle["webview"],
      },
      { getHtml: () => "" },
    );
    await webview.postMessage({
      type: "loadFile",
      filename: "aspirin.sdf",
      content: readFileSync(
        resolve(__dirname, "../../../../docs/assets/aspirin.sdf"),
      ),
    });
    assert.equal(drawing.atoms.length, 21);
    drawing.atoms[0].element = "N";
    const edited = structuredClone(drawing);

    for (let attempt = 0; attempt < 2; attempt++) {
      await registry.saveActive();
      assert.deepEqual(drawing, edited);
      assert.equal(replies.length, 1);
      const reply = replies.pop();
      assert.ok(reply?.type === "error");
      assert.match(reply.message, /Save is unavailable in Sketch/);
      assert.match(reply.message, /Save Sketch document/);
      assert.match(reply.message, /Export image/);
      assert.match(reply.detail, /unsaved/);
    }
    bridge.dispose();
  });
});
