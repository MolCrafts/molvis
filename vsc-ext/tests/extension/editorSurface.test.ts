import * as assert from "assert";
import { EditorSurface } from "../../src/extension/panels/editorSurface";
import { renderMountInject } from "../../src/extension/panels/mountInject";
import type { HostToWebviewMessage } from "../../src/protocol";

suite("EditorSurface", () => {
  test("Show controls replies once and preserves the surface for rebuilt HTML", () => {
    const sent: HostToWebviewMessage[] = [];
    const tab = new EditorSurface("quickLook", (msg) => sent.push(msg));
    const other = new EditorSurface("quickLook", () => assert.fail());
    const html = () => renderMountInject("nonce", { surface: tab.current });

    assert.match(html(), /"surface":"canvas"/);
    tab.setSurface("full");
    tab.setSurface("full");

    assert.deepStrictEqual(sent, [{ type: "setSurface", surface: "full" }]);
    assert.match(html(), /"surface":"full"/);
    assert.strictEqual(other.current, "canvas");
  });

  test("page starts full and replies only when switching back to canvas", () => {
    const sent: HostToWebviewMessage[] = [];
    const tab = new EditorSurface("page", (msg) => sent.push(msg));
    assert.strictEqual(tab.current, "full");
    tab.setSurface("full");
    tab.setSurface("canvas");
    assert.deepStrictEqual(sent, [{ type: "setSurface", surface: "canvas" }]);
    assert.strictEqual(tab.current, "canvas");
  });

  test("unknown webview values cannot become the next mount surface", () => {
    const tab = new EditorSurface("quickLook", () => assert.fail());
    tab.setSurface("compact" as never);
    assert.strictEqual(tab.current, "canvas");
  });
});
