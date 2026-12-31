import { readFileSync } from "node:fs";
import { NullEngine, Scene, UniversalCamera, Vector3 } from "@babylonjs/core";
import { AdvancedDynamicTexture, type TextBlock } from "@babylonjs/gui";
import { Frame } from "@molcrafts/molvis-core/molrs";
import { afterEach, beforeEach, expect, it, rstest } from "@rstest/core";
import "../setup_wasm";
import { MolvisApp } from "../../src/app";
import { Artist } from "../../src/artist";
import { SKELETAL } from "../../src/artist/representation";
import { StyleManager } from "../../src/artist/style_manager";
import { commands } from "../../src/commands";
import { CommandManager } from "../../src/commands/manager";
import { EventEmitter } from "../../src/events";
import { readFrames } from "../../src/io/reader";
import { SceneIndex } from "../../src/scene_index";
import { SelectionManager } from "../../src/selection_manager";
import { DEFAULT_SETTING } from "../../src/settings";

rstest.mock("../../src/dom_helpers", () => ({}));
rstest.mock("../../src/ui/manager", () => ({}));

function host() {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  scene.activeCamera = new UniversalCamera(
    "test",
    new Vector3(0, 0, -10),
    scene,
  );
  scene.updateTransformMatrix(true);
  const sceneIndex = new SceneIndex();
  const selectionManager = new SelectionManager(sceneIndex);
  const app = {
    commands,
    execute: MolvisApp.prototype.execute,
    events: new EventEmitter(),
    config: {},
    settings: {
      getLighting: () => DEFAULT_SETTING.lighting,
      getEffects: () => DEFAULT_SETTING.effects,
    },
    styleManager: new StyleManager(scene),
    world: { scene, sceneIndex, selectionManager, renderOnce() {} },
  } as unknown as MolvisApp;
  const artist = new Artist({ app });
  Object.assign(app, { artist, commandManager: new CommandManager(app) });
  const controls = new Set<TextBlock>();
  rstest.spyOn(AdvancedDynamicTexture, "CreateFullscreenUI").mockReturnValue({
    addControl(label: TextBlock) {
      controls.add(label);
      label.onDisposeObservable.add(() => controls.delete(label));
    },
    dispose() {},
  } as unknown as AdvancedDynamicTexture);
  return {
    app,
    text: () => Array.from(controls, (label) => label.text),
    controls,
    dispose() {
      artist.dispose();
      engine.dispose();
    },
  };
}

function molecule(offset = 0) {
  const frame = new Frame();
  const atoms = frame.createBlock("atoms");
  atoms.set("x", new Float64Array([offset, offset + 1, offset + 2]));
  atoms.set("y", new Float64Array(3));
  atoms.set("z", new Float64Array(3));
  atoms.set("element", ["C", "O", "H"]);
  atoms.set("id", new BigUint64Array([21n, 9007199254740993n, 5n]));
  atoms.set(
    "charge",
    new Float64Array([0.123456, -0.333333 + offset, 0.00002]),
  );
  return frame;
}

let view: ReturnType<typeof host>;
beforeEach(() => {
  view = host();
});
afterEach(() => {
  view.dispose();
  rstest.restoreAllMocks();
});

it("labels ball-and-stick atoms by symbol and domain ID through app.execute", async () => {
  const { app, text } = view;
  await app.artist.drawAtoms(molecule());
  const result = await app.execute("set_atom_labels", {
    mode: "all",
    template: "{element}{id}",
  });
  expect(result).toEqual({ shown: 3, omitted: 0 });
  expect(text()).toEqual(["C21", "O9007199254740993", "H5"]);
  await app.artist.drawAtoms(molecule(1));
  expect(text()).toEqual(["C21", "O9007199254740993", "H5"]);
  await app.execute("set_atom_labels", { mode: "none" });
  expect(text()).toEqual([]);
  await app.commandManager.undo();
  expect(text()).toEqual(["C21", "O9007199254740993", "H5"]);
  await app.commandManager.redo();
  expect(text()).toEqual([]);
});

it("keeps the live selection and displayed properties in sync on position-only frames", async () => {
  const { app, text, controls } = view;
  await app.artist.drawAtoms(molecule());
  const selection = app.world.selectionManager;
  selection.replaceAtomsByIds([1, 2, 99]);
  expect(
    await app.execute("set_atom_labels", {
      mode: "selected",
      template: "{index}: {charge}",
      maxVisible: 1,
    }),
  ).toEqual({ shown: 1, omitted: 1 });
  expect(text()).toEqual(["1: -0.333"]);
  const x = [...controls][0].left;
  app.artist.refreshAtomPositions(molecule(1));
  expect([...controls][0].left).not.toBe(x);
  expect(text()).toEqual(["1: 0.667"]);
  selection.clearSelection();
  expect(text()).toEqual([]);
  selection.replaceAtomsByIds([2]);
  expect(text()).toEqual(["2: 2.00e-5"]);
  await app.execute("set_atom_labels", {
    mode: "selected",
    template: "{element} {x}",
  });
  expect(text()).toEqual(["H 3.000"]);
  await app.commandManager.undo();
  expect(text()).toEqual(["2: 2.00e-5"]);
});

it("rejects invalid settings before changing controls or history", async () => {
  const { app, controls, text } = view;
  await app.artist.drawAtoms(molecule());
  await app.execute("set_atom_labels", { mode: "all" });
  const labels = [...controls];
  expect(() =>
    app.execute("set_atom_labels", {
      mode: "selected",
      template: "{id} {missing}",
    }),
  ).toThrow(/missing/);
  expect(() => app.execute("set_atom_labels", { mode: "nearby" })).toThrow(
    /nearby/,
  );
  expect(() =>
    app.execute("set_atom_labels", { mode: "all", maxVisible: -1 }),
  ).toThrow(/maxVisible/);
  expect([...controls]).toEqual(labels);
  expect(text()).toEqual(["C", "O", "H"]);
  await app.commandManager.undo();
  expect(text()).toEqual([]);
});

it("restores the skeletal symbols after a template override", async () => {
  const { app, text } = view;
  app.styleManager.setRepresentation(SKELETAL);
  const frame = molecule();
  const bonds = frame.createBlock("bonds");
  bonds.set("atomi", new BigUint64Array([0n]));
  bonds.set("atomj", new BigUint64Array([2n]));
  await app.artist.drawAtoms(frame);
  expect(text()).toEqual(["O"]);
  await app.execute("set_atom_labels", { mode: "all", template: "{atomId}" });
  expect(text()).toEqual(["0", "1", "2"]);
  await app.commandManager.undo();
  expect(text()).toEqual(["O"]);
});

it("reads named and vector columns only for rows with a canvas instance", async () => {
  const { app, text } = view;
  const frame = molecule();
  const atoms = frame.get("atoms");
  atoms.set("x", new Float64Array([0, 0, 2]));
  atoms.set("site-name", ["a", "b", "c"]);
  atoms.set("force", new Float64Array([1, 2, 3, 4, 5, 6]), [3, 2]);
  await app.artist.drawAtoms(frame);
  await app.execute("set_atom_labels", {
    mode: "all",
    template: "{site-name} {index} {force}",
  });
  expect(text()).toEqual(["c 2 5.000, 6.000"]);
});

it("set_atom_labels on si_cod_9011998.cif shows Si0, Si1, Si2 and returns { shown: 3, omitted: 5 }", async () => {
  const { app, text } = view;
  const input = readFileSync(
    new URL("../fixtures/si_cod_9011998.cif", import.meta.url),
    "utf8",
  );
  const [frame] = readFrames(input, "si_cod_9011998.cif");
  await app.artist.drawAtoms(frame);
  const result = await app.execute("set_atom_labels", {
    mode: "all",
    template: "{element}{index}",
    maxVisible: 3,
  });
  expect(result).toEqual({ shown: 3, omitted: 5 });
  expect(text()).toEqual(["Si0", "Si1", "Si2"]);
});

it("restores a property template across a frame without the column", async () => {
  const { app, text } = view;
  const frame = molecule();
  frame.get("atoms").set("tag", ["a", "b", "c"]);
  await app.artist.drawAtoms(frame);
  await app.execute("set_atom_labels", { mode: "all", template: "{tag}" });
  expect(text()).toEqual(["a", "b", "c"]);
  app.artist.refreshAtomPositions(molecule(1));
  expect(text()).toEqual([]);
  await app.execute("set_atom_labels", { mode: "all" });
  expect(text()).toEqual(["C", "O", "H"]);
  await app.commandManager.undo();
  expect(text()).toEqual([]);
  app.artist.refreshAtomPositions(frame);
  expect(text()).toEqual(["a", "b", "c"]);
});

it("caps a large frame at the default maxVisible", async () => {
  const { app, text } = view;
  const frame = new Frame();
  const atoms = frame.createBlock("atoms");
  atoms.set(
    "x",
    Float64Array.from({ length: 205 }, (_, i) => i),
  );
  atoms.set("y", new Float64Array(205));
  atoms.set("z", new Float64Array(205));
  await app.artist.drawAtoms(frame);
  expect(
    await app.execute("set_atom_labels", { mode: "all", template: "{index}" }),
  ).toEqual({ shown: 200, omitted: 5 });
  expect(text()).toHaveLength(200);
  expect(text()[199]).toBe("199");
});
