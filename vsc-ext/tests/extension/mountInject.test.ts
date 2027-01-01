import { runInNewContext } from "node:vm";
import * as assert from "assert";
import { renderMountInject } from "../../src/extension/panels/mountInject";

suite("renderMountInject", () => {
  test("seeds the surface a panel asks for", () => {
    const html = renderMountInject("N0NCE", { surface: "canvas" });
    assert.match(html, /nonce="N0NCE"/);
    assert.match(html, /__MOLVIS_VSCODE_INIT__/);
    assert.match(html, /"surface":"canvas"/);
  });

  test("emits nothing when a caller asks for nothing", () => {
    // Otherwise the global would quietly become mandatory for every page
    // surface, and a panel that never opted in would inherit one.
    assert.strictEqual(renderMountInject("N0NCE", undefined), "");
    assert.strictEqual(renderMountInject("N0NCE", {}), "");
  });

  test("merges rather than assigns", () => {
    // Other hosts put `config` / `settings` on the same global; a bare
    // assignment would drop them.
    assert.match(
      renderMountInject("N0NCE", { surface: "full" }),
      /Object\.assign\(window\.__MOLVIS_VSCODE_INIT__ \|\| \{\}/,
    );
  });

  test("seeds the plugin sources from molvis.plugins", () => {
    // The page restores these next to its Settings installs, as the web
    // page does for ?plugins= and Jupyter for plugins=[…].
    const html = renderMountInject("N0NCE", {
      plugins: ["acme/rings@v1", "https://localhost:8000"],
    });
    assert.match(
      html,
      /"plugins":\["acme\/rings@v1","https:\/\/localhost:8000"\]/,
    );
  });
});

suite("plugin mount options", () => {
  test("preserves plugin sources without allowing a script end tag", () => {
    const plugins = ["a/b@v1", "</ScRiPt><script>alert(1)</script>"];
    const html = renderMountInject("nonce", { plugins });
    const script = html.match(/^<script nonce="nonce">([\s\S]+?)<\/script>/i);
    assert.ok(script);
    assert.strictEqual(script[0], html);
    const init = runInNewContext(script[1], { window: {} });
    assert.deepStrictEqual(Array.from(init.mount.plugins), plugins);
  });

  test("omits an empty plugin list without losing the surface", () => {
    const plugins: string[] = [];
    assert.strictEqual(renderMountInject("nonce", { plugins }), "");
    assert.strictEqual(
      renderMountInject("nonce", { surface: "canvas", plugins }),
      renderMountInject("nonce", { surface: "canvas" }),
    );
  });
});
