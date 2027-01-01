import { once } from "node:events";
import { expect, it, rstest } from "@rstest/core";
import type { MountedMolvisViewer } from "../src/element";
import { mountMolvisViewer } from "../src/web_component_runtime";

rstest.mock("@molcrafts/molvis-core/native-chrome", () => ({
  productHeader: () => ({}),
}));
rstest.mock("@molcrafts/ui/native-error", () => ({
  createNativeErrorBar: () => ({ dataset: {} }),
}));
rstest.mock("../src/web_component_runtime", () => ({
  mountMolvisViewer: rstest.fn(),
}));

// Bind just the event base class while loading the browser entry point.
rstest.stubGlobal("HTMLElement", EventTarget);
const { MolvisViewerElement } = await import("../src/element");
rstest.unstubAllGlobals();

function mockMount() {
  const mount = {
    app: {
      setMode: rstest.fn(),
      setBackgroundColor: rstest.fn(),
      applyVisualPreset: rstest.fn(async (_preset: string) => {}),
    },
    dispose: rstest.fn(),
  };
  rstest
    .mocked(mountMolvisViewer)
    .mockResolvedValueOnce(mount as unknown as MountedMolvisViewer);
  return mount;
}

async function mountedViewer(attributes: Record<string, string> = {}) {
  const attrs = new Map(Object.entries({ src: "aspirin.sdf", ...attributes }));
  const viewer = new MolvisViewerElement();
  Object.assign(viewer, {
    isConnected: true,
    dataset: {},
    style: {},
    ownerDocument: { createElement: () => ({ dataset: {}, style: {} }) },
    observeMountedViewer: rstest.fn(),
    children: [],
    appendChild: rstest.fn(),
    getAttribute: (name: string) => attrs.get(name) ?? null,
    hasAttribute: (name: string) => attrs.has(name),
  });
  const errors: CustomEvent[] = [];
  viewer.addEventListener("molvis:error", (event) => {
    errors.push(event as CustomEvent);
  });
  function change(name: string, value: string | null) {
    const old = viewer.getAttribute(name);
    if (value === null) attrs.delete(name);
    else attrs.set(name, value);
    viewer.attributeChangedCallback(name, old, value);
  }
  const { app, dispose } = mockMount();
  await viewer.reload();
  expect(viewer.app).toBe(app);
  return { viewer, change, app, dispose, errors };
}

it("reports unknown, disabled and shared non-View modes before switching", async () => {
  for (const [attributes, mode] of [
    [{ modes: "view edit" }, "unknown"],
    [{ modes: "view edit" }, "select"],
    [{ engine: "shared" }, "edit"],
  ] as const) {
    const { viewer, change, app, dispose, errors } =
      await mountedViewer(attributes);
    change("mode", mode);
    expect(app.setMode).not.toHaveBeenCalled();
    expect(errors).toHaveLength(1);
    expect(errors[0].detail.attribute).toBe("mode");
    expect(errors[0].detail.error.message).toContain(mode);
    expect(errors[0].bubbles).toBe(true);
    expect(errors[0].composed).toBe(true);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(viewer.dataset.state).toBe("error");
    expect(viewer.app).toBeNull();
  }
});

it.each(["select", "edit", "manipulate", "measure"])(
  "reports a declared mode disabled by the mounted app after setConfig (%s)",
  async (mode) => {
    const { viewer, change, app, errors } = await mountedViewer({
      modes: `view ${mode}`,
    });
    const config = { enabledModes: ["view", mode] };
    const modeManager = {
      currentModeName: "view",
      isModeEnabled: (id: string) => config.enabledModes.includes(id),
    };
    Object.assign(app, { config, modeManager });
    // Stage ignores disabled modes without throwing.
    app.setMode.mockImplementation((id: string) => {
      if (modeManager.isModeEnabled(id)) modeManager.currentModeName = id;
    });

    change("mode", mode);
    expect(modeManager.currentModeName).toBe(mode);
    change("mode", "view");
    expect(modeManager.currentModeName).toBe("view");
    expect(errors).toEqual([]);

    config.enabledModes = ["view"];
    change("mode", mode);
    expect(modeManager.currentModeName).toBe("view");
    expect(errors).toHaveLength(1);
    expect(errors[0].detail.attribute).toBe("mode");
    expect(errors[0].detail.error.message).toContain(mode);

    const next = mockMount();
    const ready = once(viewer, "molvis:ready");
    change("mode", "view");
    await ready;
    expect(viewer.app).toBe(next.app);
  },
);

it("applies trimmed values and defaults without remounting", async () => {
  const { change, app, dispose, errors } = await mountedViewer({
    modes: "view select",
  });
  change("mode", " select ");
  change("representation", " flat ");
  change("background", " #10203080 ");
  change("mode", null);
  change("representation", null);
  expect(app.setMode.mock.calls).toEqual([["select"], ["view"]]);
  expect(app.applyVisualPreset.mock.calls).toEqual([
    ["flat"],
    ["ball-and-stick"],
  ]);
  expect(app.setBackgroundColor).toHaveBeenCalledWith("#10203080");
  expect(dispose).not.toHaveBeenCalled();
  expect(errors).toEqual([]);
});

it("rejects unknown representations before calling Stage", async () => {
  const { change, app, errors } = await mountedViewer();
  change("representation", "unknown");
  expect(app.applyVisualPreset).not.toHaveBeenCalled();
  expect(errors[0].detail.attribute).toBe("representation");
  expect(errors[0].detail.error.message).toContain("unknown");
});

it("reports a background failure and remounts on correction", async () => {
  const { viewer, change, app, errors } = await mountedViewer();
  const error = new Error("Background must be a six- or eight-digit hex color");
  app.setBackgroundColor.mockImplementation(() => {
    throw error;
  });
  change("background", "blue");
  expect(errors).toHaveLength(1);
  expect(errors[0].detail).toEqual({ attribute: "background", error });
  expect(viewer.app).toBeNull();

  const next = mockMount();
  const ready = once(viewer, "molvis:ready");
  change("background", "#0000FF");
  await ready;
  expect(viewer.app).toBe(next.app);
  expect(viewer.dataset.state).toBe("ready");
  expect(rstest.mocked(mountMolvisViewer).mock.lastCall?.[1].background).toBe(
    "#0000FF",
  );
});

it("attributes a rejected preset to representation even after a mode change", async () => {
  const { viewer, change, app, errors } = await mountedViewer({
    modes: "view select",
  });
  const error = new Error("command failed");
  app.applyVisualPreset.mockRejectedValueOnce(error);
  change("representation", "wireframe");
  change("mode", "select");
  await Promise.resolve();
  expect(errors).toHaveLength(1);
  expect(errors[0].detail).toEqual({ attribute: "representation", error });
  expect(viewer.app).toBeNull();
});

it("ignores a superseded preset rejection on the same mount", async () => {
  const { viewer, change, app, errors } = await mountedViewer();
  app.applyVisualPreset.mockRejectedValueOnce(new Error("old preset"));
  change("representation", "wireframe");
  change("representation", "tube");
  await Promise.resolve();
  expect(errors).toEqual([]);
  expect(viewer.app).toBe(app);
});

it("ignores late preset failures after a reload", async () => {
  const { viewer, change, app, errors } = await mountedViewer();
  let reject!: (reason: Error) => void;
  app.applyVisualPreset.mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  change("representation", "tube");
  const next = mockMount();
  await viewer.reload();
  reject(new Error("old mount"));
  await Promise.resolve();
  expect(errors).toEqual([]);
  expect(viewer.app).toBe(next.app);
  expect(next.dispose).not.toHaveBeenCalled();
});
