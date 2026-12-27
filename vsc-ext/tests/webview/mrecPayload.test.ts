import * as assert from "assert";
import { normalizeMrecPayload } from "../../src/webview/mrecPayload";

suite("webview/mrecPayload", () => {
  test("keeps packed Uint8Array values as they are", () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const out = normalizeMrecPayload({ "c/0": bytes });
    assert.strictEqual(out["c/0"], bytes);
  });

  test("coerces ArrayBuffer and Buffer-JSON shapes to Uint8Array", () => {
    const out = normalizeMrecPayload({
      raw: new Uint8Array([4, 5]).buffer,
      json: { type: "Buffer", data: [6, 7] },
    });
    assert.deepStrictEqual([...out.raw], [4, 5]);
    assert.deepStrictEqual([...out.json], [6, 7]);
  });

  test("rejects a value that is not bytes", () => {
    assert.throws(
      () => normalizeMrecPayload({ bad: "e30=" }),
      /entry "bad" was not binary/,
    );
  });
});
