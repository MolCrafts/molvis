import type { MolvisConfig } from "@molcrafts/molvis-stage";
import { loadFileContent } from "@molcrafts/molvis-stage/io";
import { expect, it, rstest } from "@rstest/core";
import type { MolvisViewerOptions } from "../src/element";
import { mountMolvisViewer } from "../src/web_component_runtime";

rstest.mock("@babylonjs/core", () => ({ Engine: class {} }));
rstest.mock("@molcrafts/molvis-stage/io", () => ({
  loadFileContent: rstest.fn(),
}));
rstest.mock("../src/shared_engine", () => ({
  SharedViewerEngine: {
    acquire: () => ({
      engine: {},
      add: rstest.fn(),
      invalidate: rstest.fn(),
      remove: rstest.fn(),
    }),
  },
}));
rstest.mock("@molcrafts/molvis-stage", () => ({
  ModeType: { View: "view" },
  Molvis: class {
    world = { fit: rstest.fn() };
    modeManager = { currentModeName: "view" };
    applyVisualPreset = rstest.fn();
    start = rstest.fn();
    destroy = rstest.fn();
    constructor(
      _root: unknown,
      readonly config: MolvisConfig,
    ) {}
    setMode(mode: string) {
      if (
        !this.config.enabledModes ||
        this.config.enabledModes.some((id) => id === mode)
      ) {
        this.modeManager.currentModeName = mode;
      }
    }
  },
}));

const root = {
  ownerDocument: {
    createElement: () => ({ style: {} }),
    defaultView: {
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
    },
  },
  appendChild: rstest.fn(),
} as unknown as HTMLElement;

const options: MolvisViewerOptions = {
  engine: "shared",
  format: "xyz",
  content: "2\nhydrogen\nH 0 0 0\nH 0 0 0.74\n",
  representation: "ball-and-stick",
  controls: [],
  modes: ["view"],
  mode: "view",
  width: "100%",
  height: "420px",
};

it("keeps the shared app interactive for View alone", async () => {
  const mounted = await mountMolvisViewer(
    root,
    options,
    new AbortController().signal,
  );
  const { app } = mounted;
  expect(app.config.gui).toBe(false);
  expect(app.config.interactive).toBe(true);
  expect(app.config.enabledModes).toEqual(["view"]);
  for (const mode of ["select", "edit", "manipulate", "measure", "view"]) {
    app.setMode(mode);
    expect(app.modeManager?.currentModeName).toBe("view");
  }
  mounted.dispose();
});

it("starts an own-engine app in its requested mode and honors its mode list", async () => {
  const mounted = await mountMolvisViewer(
    root,
    { ...options, engine: "own", modes: ["view", "select"], mode: "select" },
    new AbortController().signal,
  );
  const { app } = mounted;
  expect(app.config.enabledModes).toEqual(["view", "select"]);
  expect(app.modeManager?.currentModeName).toBe("select");
  app.setMode("edit");
  expect(app.modeManager?.currentModeName).toBe("select");
  app.setMode("view");
  expect(app.modeManager?.currentModeName).toBe("view");
  mounted.dispose();
});

it("loads inline extxyz through the XYZ reader", async () => {
  const mounted = await mountMolvisViewer(
    root,
    { ...options, format: "extxyz" },
    new AbortController().signal,
  );
  expect(loadFileContent).toHaveBeenCalledWith(
    mounted.app,
    options.content,
    "inline.xyz",
    "xyz",
  );
  mounted.dispose();
});
