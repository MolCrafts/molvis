import { EventEmitter } from "node:events";
import * as assert from "assert";
import type { WebviewToHostMessage } from "../../src/protocol";
import {
  type CapabilityContext,
  createCapabilityRegistry,
} from "../../src/webview/capabilities";

function stage(label: string, messages: WebviewToHostMessage[] = []) {
  const events = new EventEmitter();
  const app = {
    events,
    system: { frame: {} },
  } as unknown as CapabilityContext["app"];
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let loads = 0;
  let fail = false;
  const registry = createCapabilityRegistry({
    app,
    host: { postMessage: (message) => messages.push(message) },
    async loadOutline() {
      loads++;
      await gate;
      return {
        buildStructureOutline() {
          if (fail) throw new Error("Outline unavailable");
          return {
            roots: [{ id: label, label, kind: "source", atomCount: 1 }],
          };
        },
      };
    },
  });
  return {
    registry,
    events,
    messages,
    resume,
    loads: () => loads,
    failBuild: (value: boolean) => {
      fail = value;
    },
    listeners: () => events.listenerCount("frame-rendered"),
  };
}

suite("webview/capabilities", () => {
  test("concurrent enables wait for one subscription and initial outline", async () => {
    const view = stage("Si");
    const first = view.registry.enable("outline");
    const second = view.registry.enable("outline");
    await Promise.resolve();
    assert.strictEqual(view.loads(), 1);
    assert.strictEqual(view.registry.isEnabled("outline"), false);
    view.resume();
    await second;
    assert.strictEqual(view.registry.isEnabled("outline"), true);
    await first;
    assert.strictEqual(view.listeners(), 1);
    assert.deepStrictEqual(
      view.messages.map((m) =>
        m.type === "capabilityState" ? m.status : m.type,
      ),
      ["loading", "structureOutline", "ready"],
    );
    view.events.emit("frame-rendered", { changeKind: "position" });
    assert.strictEqual(view.messages.length, 3);
    view.events.emit("frame-rendered", { changeKind: "full" });
    assert.strictEqual(view.messages.length, 4);
    view.registry.disable("outline");
    assert.strictEqual(view.listeners(), 0);
    assert.deepStrictEqual(view.messages.at(-2), {
      type: "structureOutline",
      outline: { roots: [] },
    });
  });

  test("disable during import cancels that activation and permits a fresh enable", async () => {
    const view = stage("Si");
    const pending = view.registry.enable("outline");
    await Promise.resolve();
    view.registry.disable("outline");
    const count = view.messages.length;
    view.resume();
    await pending;
    assert.strictEqual(view.messages.length, count);
    assert.strictEqual(view.listeners(), 0);
    assert.strictEqual(view.registry.isEnabled("outline"), false);
    await view.registry.enable("outline");
    assert.strictEqual(view.listeners(), 1);
  });

  test("a replaced app cannot overwrite its successor or start settings after disposal", async () => {
    const old = stage("old");
    const pending = old.registry.enable("outline");
    await Promise.resolve();
    assert.strictEqual(old.loads(), 1);
    old.registry.dispose();
    const next = stage("new", old.messages);
    next.resume();
    await next.registry.enable("outline");
    assert.deepStrictEqual(next.messages.at(-2), {
      type: "structureOutline",
      outline: {
        roots: [{ id: "new", label: "new", kind: "source", atomCount: 1 }],
      },
    });
    const count = next.messages.length;
    old.resume();
    await pending;
    await old.registry.enable("settings");
    old.events.emit("frame-rendered", { changeKind: "full" });
    assert.strictEqual(next.messages.length, count);
    assert.strictEqual(old.listeners(), 0);
    assert.strictEqual(next.listeners(), 1);
    next.registry.dispose();
    assert.strictEqual(next.listeners(), 0);
  });

  test("initial outline failure removes the listener and allows retry", async () => {
    const view = stage("Si");
    view.failBuild(true);
    view.resume();
    await view.registry.enable("outline");
    assert.deepStrictEqual(view.messages.at(-1), {
      type: "capabilityState",
      id: "outline",
      status: "error",
      message: "Outline unavailable",
    });
    assert.strictEqual(view.listeners(), 0);
    assert.strictEqual(view.registry.isEnabled("outline"), false);
    view.failBuild(false);
    await view.registry.enable("outline");
    assert.strictEqual(view.listeners(), 1);
    assert.strictEqual(view.registry.isEnabled("outline"), true);
  });
});
