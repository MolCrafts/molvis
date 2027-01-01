import * as assert from "assert";
import type { LoadMode } from "../../src/protocol";
import {
  asHostBytes,
  WebviewHostRangeSource,
  WebviewHostRanges,
} from "../../src/webview/hostRangeSource";

suite("hostRangeSource", () => {
  test("kind is host and size is the declared byte length", async () => {
    const src = new WebviewHostRangeSource(
      "file:///tmp/a.dump",
      4096,
      () => {},
    );
    assert.strictEqual(src.kind, "host");
    assert.strictEqual(await src.size(), 4096);
  });

  test("multiplexes fetchIds and ignores late bytes", async () => {
    const posts: Array<{ fetchId: number }> = [];
    const src = new WebviewHostRangeSource("file:///tmp/a.dump", 16, (msg) => {
      if (msg.type === "readRange") posts.push({ fetchId: msg.fetchId });
    });
    const a = src.readRange(0, 4);
    const b = src.readRange(4, 8);
    const [first, second] = posts;
    assert.notStrictEqual(first.fetchId, second.fetchId);
    src.deliver(second.fetchId, new Uint8Array([4, 5, 6, 7]));
    src.deliver(-1, new Uint8Array([9]));
    src.deliver(first.fetchId, new Uint8Array([0, 1, 2, 3]));
    assert.deepStrictEqual([...(await a)], [0, 1, 2, 3]);
    assert.deepStrictEqual([...(await b)], [4, 5, 6, 7]);
  });

  test("a later source cannot claim an earlier source's fetch", async () => {
    const ids: number[] = [];
    const source = (uri: string) =>
      new WebviewHostRangeSource(uri, 16, (message) => {
        if (message.type === "readRange") ids.push(message.fetchId);
      });
    const first = source("file:///a.dump");
    const a = first.readRange(0, 1);
    const second = source("file:///b.dump");
    const b = second.readRange(0, 1);
    assert.notStrictEqual(ids[0], ids[1]);
    second.deliver(ids[0], Uint8Array.of(1));
    first.deliver(ids[0], Uint8Array.of(1));
    second.deliver(ids[1], Uint8Array.of(2));
    assert.deepStrictEqual(await a, Uint8Array.of(1));
    assert.deepStrictEqual(await b, Uint8Array.of(2));
  });
});

suite("WebviewHostRanges", () => {
  function setup() {
    const ids: number[] = [];
    const ranges = new WebviewHostRanges((message) => {
      if (message.type === "readRange") ids.push(message.fetchId);
    });
    /** Load one streamed file and hand back its source. */
    const open = (filename: string, mode?: LoadMode) =>
      ranges.load(mode, async (source) =>
        source({ uri: `file:///${filename}`, size: 1024 }),
      );
    const reply = (fetchId: number, value: number) =>
      ranges.receive({ type: "bytes", fetchId, data: Uint8Array.of(value) });
    return { ranges, ids, open, reply };
  }

  test("augment keeps outstanding and subsequent reads of both sources separate", async () => {
    const { ranges, ids, open, reply } = setup();
    const a = await open("a.dcd");
    const first = a.readRange(0, 1);
    const b = await open("b.dcd", "augment");
    const second = b.readRange(0, 1);
    const failed = a.readRange(1, 2);
    const next = a.readRange(2, 3);
    reply(-1, 100);
    reply(ids[0], 1);
    reply(ids[0], 99);
    ranges.receive({
      type: "bytes",
      fetchId: ids[2],
      data: null,
      error: "read failed",
    });
    reply(ids[3], 3);
    reply(ids[1], 2);
    await assert.rejects(failed, /read failed/);
    assert.deepStrictEqual(await Promise.all([first, second, next]), [
      Uint8Array.of(1),
      Uint8Array.of(2),
      Uint8Array.of(3),
    ]);
  });

  test("replace retires all old reads even when reopening the same URI", async () => {
    const { ids, open, reply } = setup();
    const a = await open("a.dcd");
    const b = await open("b.dcd", "augment");
    const old = [a.readRange(0, 1), b.readRange(0, 1)].map((read) =>
      assert.rejects(read, /replaced/),
    );
    const fresh = (await open("a.dcd", "replace")).readRange(0, 1);
    reply(ids[0], 100);
    reply(ids[2], 2);
    await Promise.all(old);
    await assert.rejects(a.readRange(1, 2), /replaced/);
    assert.deepStrictEqual(await fresh, Uint8Array.of(2));
    assert.strictEqual(ids.length, 3);
  });

  test("the scene on screen stays readable until its replacement has loaded", async () => {
    const { ranges, ids, open, reply } = setup();
    const a = await open("a.dcd");
    await assert.rejects(
      ranges.load("replace", async (source) => {
        const header = source({ uri: "file:///b.dcd", size: 8 }).readRange(
          0,
          1,
        );
        const seek = a.readRange(0, 1);
        reply(ids[1], 7);
        assert.deepStrictEqual(await seek, Uint8Array.of(7));
        ranges.receive({
          type: "bytes",
          fetchId: ids[0],
          data: null,
          error: "no such file",
        });
        await header;
      }),
      /no such file/,
    );
    const after = a.readRange(1, 2);
    reply(ids[2], 8);
    assert.deepStrictEqual(await after, Uint8Array.of(8));
  });

  test("whole-file loads keep streams for extend and replace them by default", async () => {
    const { ranges, ids, open, reply } = setup();
    const source = await open("a.dcd");
    await ranges.load("extend", async () => {});
    const frame = source.readRange(0, 1);
    reply(ids[0], 1);
    assert.deepStrictEqual(await frame, Uint8Array.of(1));
    const pending = assert.rejects(source.readRange(1, 2), /replaced/);
    await ranges.load(undefined, async () => {});
    await pending;
  });

  test("disposal rejects all pending reads and prevents new requests", async () => {
    const { ranges, ids, open } = setup();
    const a = await open("a.dcd");
    const b = await open("b.dcd", "augment");
    const pending = [a.readRange(0, 1), b.readRange(0, 1), b.readRange(1, 2)];
    ranges.dispose();
    await Promise.all(pending.map((read) => assert.rejects(read, /disposed/)));
    await assert.rejects(b.readRange(2, 3), /disposed/);
    const late = await open("c.dcd");
    await assert.rejects(late.readRange(0, 1), /disposed/);
    assert.strictEqual(ids.length, 3);
  });
});

suite("asHostBytes", () => {
  test("accepts Uint8Array and ArrayBuffer", () => {
    const u8 = new Uint8Array([1, 2, 3]);
    assert.deepStrictEqual([...(asHostBytes(u8) as Uint8Array)], [1, 2, 3]);
    const fromBuf = asHostBytes(u8.buffer);
    assert.deepStrictEqual([...(fromBuf as Uint8Array)], [1, 2, 3]);
  });

  test("copies a view onto a larger buffer", () => {
    const backing = new Uint8Array([9, 1, 2, 3, 9]);
    const view = backing.subarray(1, 4);
    const packed = asHostBytes(view);
    assert.ok(packed);
    assert.deepStrictEqual([...packed], [1, 2, 3]);
    assert.strictEqual(packed.byteOffset, 0);
    assert.strictEqual(packed.buffer.byteLength, 3);
  });

  test("accepts Node Buffer JSON shape", () => {
    const packed = asHostBytes({ type: "Buffer", data: [4, 5] });
    assert.deepStrictEqual([...(packed as Uint8Array)], [4, 5]);
  });

  test("rejects missing or non-binary payloads", () => {
    assert.strictEqual(asHostBytes(null), null);
    assert.strictEqual(asHostBytes(undefined), null);
    assert.strictEqual(asHostBytes({}), null);
    assert.strictEqual(asHostBytes("abc"), null);
  });
});
