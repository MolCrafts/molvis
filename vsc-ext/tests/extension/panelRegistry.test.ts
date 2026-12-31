import * as assert from "assert";
import { InMemoryPanelRegistry } from "../../src/extension/panels/panelRegistry";
import type { PanelHandle } from "../../src/extension/types";

/** A minimal `PanelHandle` mock that looks like a `WebviewView`. */
function makePanelHandle(opts: {
  webview?: Partial<PanelHandle["webview"]>;
  visible?: boolean;
  viewType?: string;
}): PanelHandle {
  return {
    webview: (opts.webview ?? { html: "" }) as PanelHandle["webview"],
    visible: opts.visible ?? true,
    ...(opts.viewType ? { viewType: opts.viewType } : {}),
  } as PanelHandle;
}

suite("panelRegistry", () => {
  test("Save and Reload View follow focus across visible editors", async () => {
    const registry = new InMemoryPanelRegistry();
    const calls: string[] = [];
    function editor(name: string) {
      return {
        ...makePanelHandle({
          webview: {
            async postMessage(message) {
              calls.push(`${name} ${message.type}`);
              return true;
            },
            set html(value: string) {
              calls.push(`${name} html ${value}`);
            },
          },
        }),
        active: false,
      };
    }
    const stage = editor("Stage");
    const quick = editor("Quick look");
    registry.register(stage, { getHtml: () => "rebuilt" });
    registry.register(quick, {
      getHtml: () => "unused",
      reload: async () => {
        calls.push("Quick look reload");
      },
    });

    quick.active = true;
    await registry.saveActive();
    await registry.reloadActive();
    assert.deepStrictEqual(calls.splice(0), [
      "Quick look triggerSave",
      "Quick look reload",
    ]);

    quick.active = false;
    stage.active = true;
    await registry.saveActive();
    await registry.reloadActive();
    assert.deepStrictEqual(calls.splice(0), [
      "Stage triggerSave",
      "Stage html rebuilt",
    ]);

    stage.active = false;
    await registry.saveActive();
    await registry.reloadActive();
    assert.deepStrictEqual(calls, []);
  });

  test("an async reload cannot follow focus to a second visible editor", async () => {
    const registry = new InMemoryPanelRegistry();
    const first = { ...makePanelHandle({}), active: true };
    const second = { ...makePanelHandle({}), active: false };
    let reloads = 0;
    registry.register(first, {
      getHtml: () => "",
      reload: async () => {
        reloads++;
        await Promise.resolve();
        first.active = false;
        second.active = true;
      },
    });
    registry.register(second, {
      getHtml: () => "",
      reload: async () => {
        reloads++;
      },
    });
    await registry.reloadActive();
    assert.strictEqual(reloads, 1);
    assert.ok(second.active);
  });

  test("forEachVisible only visits visible panels", async () => {
    const registry = new InMemoryPanelRegistry();

    const visiblePanel = makePanelHandle({ visible: true });
    const hiddenPanel = makePanelHandle({ visible: false });

    registry.register(visiblePanel, { getHtml: () => "visible" });
    registry.register(hiddenPanel, { getHtml: () => "hidden" });

    const htmlValues: string[] = [];
    await registry.forEachVisible((_panel, meta) => {
      htmlValues.push(meta.getHtml());
    });

    assert.deepStrictEqual(htmlValues, ["visible"]);
  });

  test("unregister removes panel from traversal", async () => {
    const registry = new InMemoryPanelRegistry();
    const panel = makePanelHandle({});

    registry.register(panel, { getHtml: () => "x" });
    registry.unregister(panel);

    let calls = 0;
    await registry.forEachVisible(() => {
      calls += 1;
    });

    assert.strictEqual(calls, 0);
  });

  test("getRegisteredViewTypes reads viewType from meta (WebviewView path)", () => {
    const registry = new InMemoryPanelRegistry();
    // Simulate a WebviewView which has no native viewType property; the
    // registry must surface the explicit viewType carried in its meta.
    const panel = makePanelHandle({ visible: true });

    registry.register(panel, {
      getHtml: () => "",
      viewType: "molvis.someWebviewView",
    });

    const types = registry.getRegisteredViewTypes();
    assert.ok(types.includes("molvis.someWebviewView"));
  });

  test("getRegisteredViewTypes falls back to panel.viewType (WebviewPanel path)", () => {
    const registry = new InMemoryPanelRegistry();
    const panel = makePanelHandle({ viewType: "molvis.stage" });

    registry.register(panel, { getHtml: () => "" });

    const types = registry.getRegisteredViewTypes();
    assert.ok(types.includes("molvis.stage"));
  });

  test("visitPanels visits all panels regardless of visibility", async () => {
    const registry = new InMemoryPanelRegistry();
    const visible = makePanelHandle({ visible: true });
    const hidden = makePanelHandle({ visible: false });

    registry.register(visible, { getHtml: () => "v" });
    registry.register(hidden, { getHtml: () => "h" });

    const values: string[] = [];
    await registry.visitPanels((_panel, meta) => {
      values.push(meta.getHtml());
    });

    assert.deepStrictEqual(values.sort(), ["h", "v"]);
  });
});
