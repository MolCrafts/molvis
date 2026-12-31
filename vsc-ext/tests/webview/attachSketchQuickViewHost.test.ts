import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { InMemoryPanelRegistry } from "../../src/extension/panels/panelRegistry";
import type { PanelHandle } from "../../src/extension/types";
import type { WebviewToHostMessage } from "../../src/protocol";
import { attachSketchQuickViewHost } from "../../src/webview/attachSketchQuickViewHost";
import type { MolMoleculeData } from "../../src/webview/mol_v2000";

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
