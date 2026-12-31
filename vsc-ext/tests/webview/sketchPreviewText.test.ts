import * as assert from "assert";
import { tryParseMolV2000 } from "../../src/webview/mol_v2000";
import { sketchPreviewText } from "../../src/webview/sketchPreviewText";

const table = `carbon
  MolVis

  1  0  0  0  0  0  0  0  0  0999 V2000
    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
M  CHG  1   1   1
M  END`;

suite("Sketch preview text", () => {
  const preview = (text: string, sketchPrefix = true) =>
    sketchPreviewText({
      type: "loadFile",
      filename: "collection.sdf",
      content: new TextEncoder().encode(text),
      sketchPrefix,
    });

  test("a bounded read keeps the first table through its properties", () => {
    for (const newline of ["\n", "\r\n", "\r"]) {
      const first = table.replaceAll("\n", newline);
      const text = preview([first, "$$$$", "partial"].join(newline));
      assert.strictEqual(text, first);
      assert.strictEqual(tryParseMolV2000(text)?.atoms[0].element, "C");
    }
  });

  test("a clipped table cannot borrow a terminator from the next record", () => {
    const clipped = table.slice(0, -1);
    assert.strictEqual(preview(clipped), null);
    assert.strictEqual(preview([clipped, "$$$$", table].join("\n")), null);
    assert.strictEqual(preview(clipped, false), clipped);
  });
});
