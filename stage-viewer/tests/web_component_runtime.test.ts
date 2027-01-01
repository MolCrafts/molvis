import type { MolvisConfig } from "@molcrafts/molvis-stage";
import { loadFileContent } from "@molcrafts/molvis-stage/io";
import { afterEach, expect, it, rstest } from "@rstest/core";
import type { MolvisViewerOptions } from "../src/element";
import {
  canvasLabel,
  mountMolvisStyleGallery,
  mountMolvisViewer,
} from "../src/web_component_runtime";

rstest.mock("@babylonjs/core", () => ({
  Engine: class {
    registerView = rstest.fn();
    unRegisterView = rstest.fn();
    dispose = rstest.fn();
  },
}));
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
  findVisualPreset: (id: string) => ({
    id,
    name: id === "graph" ? "Graph" : "Ball and Stick",
  }),
  Molvis: class {
    canvas: unknown;
    world = { fit: rstest.fn(), camera: { beta: 1 } };
    modeManager = { currentModeName: "view" };
    applyVisualPreset = rstest.fn();
    start = rstest.fn();
    destroy = rstest.fn();
    constructor(
      root: HTMLElement,
      readonly config: MolvisConfig,
    ) {
      this.canvas = config.gui === false ? root : { setAttribute: rstest.fn() };
    }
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
    baseURI: "file:///structures/",
    createElement: () => ({
      style: {},
      dataset: {},
      setAttribute: rstest.fn(),
      append: rstest.fn(),
      appendChild: rstest.fn(),
      addEventListener: rstest.fn(),
    }),
    defaultView: {
      IntersectionObserver: class {
        observe() {}
        disconnect() {}
      },
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
    },
  },
  appendChild: rstest.fn(),
  querySelectorAll: () => [],
} as unknown as HTMLElement;

afterEach(() => {
  rstest.unstubAllGlobals();
  rstest.clearAllMocks();
});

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

it("uses a neutral inline name and preserves extensionless filenames", () => {
  expect(canvasLabel(undefined)).toBe("Molecular structure");
  expect(canvasLabel("  ", "POSCAR", "Graph")).toBe("POSCAR rendered as Graph");
});

it.each(["own", "shared"] as const)(
  "names the %s viewer and restores the decoded filename without reloading",
  async (engine) => {
    const fetchSource = rstest.fn(async () => new Response(options.content));
    rstest.stubGlobal("fetch", fetchSource);
    const mounted = await mountMolvisViewer(
      root,
      {
        ...options,
        engine,
        content: undefined,
        src: "run%201.v2.xyz?token=x#frame",
        label: " Caffeine ",
      },
      new AbortController().signal,
    );
    const { canvas } = mounted.app;
    expect(canvas.setAttribute).toHaveBeenCalledWith("aria-label", "Caffeine");
    mounted.setLabel("   ");
    expect(canvas.setAttribute).toHaveBeenLastCalledWith(
      "aria-label",
      "run 1.v2",
    );
    expect(fetchSource).toHaveBeenCalledTimes(1);
    expect(loadFileContent).toHaveBeenCalledTimes(1);
    mounted.dispose();
  },
);

it("names only the requested gallery views in order and renames them as text", async () => {
  const mounted = await mountMolvisStyleGallery(
    root,
    {
      format: "xyz",
      content: options.content,
      label: "Caffeine",
      representations: ["graph", "ball-and-stick"],
      rotationSpeed: 0,
    },
    new AbortController().signal,
  );
  expect(mounted.apps).toHaveLength(2);
  for (const app of mounted.apps)
    expect(app.config.engine).toBe(mounted.engine);
  const [first, second] = mounted.apps;
  expect(first.canvas.setAttribute).toHaveBeenCalledWith(
    "aria-label",
    "Caffeine rendered as Graph",
  );
  expect(second.canvas.setAttribute).toHaveBeenCalledWith(
    "aria-label",
    "Caffeine rendered as Ball and Stick",
  );
  mounted.setLabel("<b>Hydrogen</b>");
  expect(first.canvas.setAttribute).toHaveBeenLastCalledWith(
    "aria-label",
    "<b>Hydrogen</b> rendered as Graph",
  );
  mounted.setLabel(null);
  expect(second.canvas.setAttribute).toHaveBeenLastCalledWith(
    "aria-label",
    "Molecular structure rendered as Ball and Stick",
  );
  expect(loadFileContent).toHaveBeenCalledTimes(2);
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
