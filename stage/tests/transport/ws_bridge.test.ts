import { Observable } from "@babylonjs/core";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  rstest,
} from "@rstest/core";
import type { MolvisApp } from "../../src/app";
import { EventEmitter } from "../../src/events";
import { loadTextTrajectory } from "../../src/io/reader";
import { SliceModifier } from "../../src/modifiers/SliceModifier";
import { FileDataSource } from "../../src/pipeline/data_source";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import { System } from "../../src/system";
import { attachWebSocketBridge, WebSocketBridge } from "../../src/transport";
import {
  decodeBinaryFrame,
  encodeBinaryFrame,
} from "../../src/transport/ws_bridge";
import "../setup_wasm";

describe("decodeBinaryFrame", () => {
  it("round-trips a JSON payload with no buffers", () => {
    const encoded = encodeBinaryFrame({ jsonrpc: "2.0", id: 1 }, []);
    const { json, buffers } = decodeBinaryFrame(encoded);
    expect(json).toEqual({ jsonrpc: "2.0", id: 1 });
    expect(buffers).toHaveLength(0);
  });

  it("round-trips a JSON payload with one buffer", () => {
    const payload = new Uint8Array([1, 2, 3, 4]).buffer;
    const encoded = encodeBinaryFrame({ method: "x" }, [payload]);
    const { json, buffers } = decodeBinaryFrame(encoded);
    expect(json).toEqual({ method: "x" });
    expect(buffers).toHaveLength(1);
    expect(buffers[0].byteLength).toBe(4);
    expect(buffers[0].getUint8(0)).toBe(1);
  });

  it("rejects a frame too short to hold a buffer count", () => {
    expect(() => decodeBinaryFrame(new ArrayBuffer(2))).toThrow();
  });

  it("rejects a buffer count whose header overflows the payload", () => {
    // bufferCount = 1000 → header would need 8004 bytes, far past the 4-byte buf.
    const buf = new ArrayBuffer(4);
    new DataView(buf).setUint32(0, 1000, true);
    expect(() => decodeBinaryFrame(buf)).toThrow();
  });

  it("rejects a buffer table whose lengths exceed the payload", () => {
    // 1 buffer claiming length 9999 in an 8-byte total frame.
    const buf = new ArrayBuffer(12);
    const view = new DataView(buf);
    view.setUint32(0, 1, true); // bufferCount = 1
    view.setUint32(4, 0, true); // offset = 0
    view.setUint32(8, 9999, true); // length = 9999 (overflow)
    expect(() => decodeBinaryFrame(buf)).toThrow();
  });
});

class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  static latest: FakeSocket;
  readyState = FakeSocket.OPEN;
  sent: string[] = [];

  constructor() {
    super();
    FakeSocket.latest = this;
  }

  send(data: string) {
    this.sent.push(data);
  }

  ready() {
    this.dispatchEvent(
      new MessageEvent("message", { data: '{"type":"ready"}' }),
    );
  }

  close(code: number, reason: string) {
    this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event("close"), { code, reason }));
  }
}

function fakeApp() {
  const selectionManager = Object.assign(new EventEmitter(), {
    getSelectedMeta: rstest.fn(() => ({
      atoms: { atomId: [] },
      bonds: { bondId: [] },
    })),
  });
  const app = {
    modifierPipeline: new ModifierPipeline(),
    events: new EventEmitter(),
    objects: new EventEmitter(),
    primary: { selection: selectionManager },
    world: { camera: { onViewMatrixChangedObservable: new Observable() } },
    system: new System(),
  } as unknown as MolvisApp;
  return { app, selectionManager };
}

function controller() {
  const { app, selectionManager } = fakeApp();
  const opts = {
    wsUrl: "ws://localhost/ws",
    onConnected: rstest.fn(),
    onError: rstest.fn(),
    onDisconnected: rstest.fn(),
  };
  const dispose = attachWebSocketBridge(app, opts);
  return { app, opts, selectionManager, dispose, socket: FakeSocket.latest };
}

describe("controller disconnect", () => {
  beforeEach(() => {
    rstest.stubGlobal("WebSocket", FakeSocket);
  });
  afterEach(() => {
    rstest.unstubAllGlobals();
  });

  it("reports 1001 kernel stopped once, stops forwarding and keeps the XYZ trajectory and slice modifier", async () => {
    const { app, opts, selectionManager, socket, dispose } = controller();
    const pipeline = app.modifierPipeline;
    const { trajectory } = loadTextTrajectory(
      "2\nframe 0\nH 0 0 0\nH 0 0 0.74\n2\nframe 1\nH 0 0 0\nH 0 0 0.75\n",
      "hydrogen.xyz",
    );
    const source = new FileDataSource(trajectory);
    app.system.trajectory = trajectory;
    const slice = new SliceModifier();
    pipeline.addSource(source);
    pipeline.addModifier(slice);
    socket.ready();
    await Promise.resolve();
    expect(opts.onConnected).toHaveBeenCalledTimes(1);
    expect(pipeline.session()?.address).toBe(opts.wsUrl);
    selectionManager.emit("selection-change", {});
    expect(selectionManager.getSelectedMeta).toHaveBeenCalledTimes(2);

    socket.close(1001, "kernel stopped");
    socket.close(1006, "");
    expect(opts.onDisconnected).toHaveBeenCalledTimes(1);
    expect(opts.onDisconnected).toHaveBeenCalledWith(1001, "kernel stopped");
    expect(opts.onError).not.toHaveBeenCalled();
    selectionManager.emit("selection-change", {});
    expect(selectionManager.getSelectedMeta).toHaveBeenCalledTimes(2);
    expect(pipeline.session()).toBeNull();
    expect(app.system.trajectory).toBe(trajectory);
    expect(pipeline.sources()).toEqual([source]);
    expect(pipeline.modifiers()).toEqual([slice]);
    expect((await source.getFrame(1)).get("atoms").nRows).toBe(2);
    dispose();
    pipeline.clear();
  });

  it("does not install a stale row if the connection drops immediately after ready", async () => {
    const { app, opts, socket } = controller();
    socket.ready();
    socket.close(1006, "");
    await Promise.resolve();
    expect(opts.onDisconnected).toHaveBeenCalledWith(1006, "");
    expect(opts.onConnected).not.toHaveBeenCalled();
    expect(app.modifierPipeline.session()).toBeNull();
  });

  it("reports only the handshake error before ready", async () => {
    const { opts, socket, dispose } = controller();
    socket.close(1008, "auth");
    await Promise.resolve();
    await Promise.resolve();
    expect(opts.onError).toHaveBeenCalledTimes(1);
    expect(String(opts.onError.mock.calls[0][0])).toContain("1008, auth");
    expect(opts.onConnected).not.toHaveBeenCalled();
    expect(opts.onDisconnected).not.toHaveBeenCalled();
    dispose();
  });

  it.each(["remove", "dispose"])("stays quiet on local %s", async (action) => {
    const { app, opts, socket, dispose } = controller();
    socket.ready();
    await Promise.resolve();
    const pipeline = app.modifierPipeline;
    if (action === "remove") pipeline.removeEntry(pipeline.session()!.id);
    else dispose();
    expect(socket.readyState).toBe(3);
    expect(pipeline.session()).toBeNull();
    expect(opts.onDisconnected).not.toHaveBeenCalled();
    dispose();
  });

  it("ignores a late close and disposal after session replacement", async () => {
    const { app, socket, opts, dispose } = controller();
    socket.ready();
    await Promise.resolve();
    const disposeNext = attachWebSocketBridge(app, {
      ...opts,
      wsUrl: "ws://next",
    });
    FakeSocket.latest.ready();
    await Promise.resolve();
    socket.close(1000, "");
    dispose();
    expect(app.modifierPipeline.session()?.address).toBe("ws://next");
    expect(opts.onDisconnected).not.toHaveBeenCalled();
    disposeNext();
  });

  it("keeps sending after an older socket closes on the same bridge", async () => {
    const { app } = fakeApp();
    const bridge = new WebSocketBridge(app);
    const first = bridge.connect("ws://first", "", "first");
    const old = FakeSocket.latest;
    old.ready();
    await first;
    bridge.disconnect();
    const second = bridge.connect("ws://second", "", "second");
    const current = FakeSocket.latest;
    current.ready();
    await second;
    old.close(1000, "");
    bridge.sendEvent("event.frame_changed", { index: 1 });
    expect(current.sent).toHaveLength(1);
    expect(JSON.parse(current.sent[0]).method).toBe("event.frame_changed");
    bridge.disconnect();
  });
});
