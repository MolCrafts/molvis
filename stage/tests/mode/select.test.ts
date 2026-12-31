import "../setup_wasm";
import { readFileSync } from "node:fs";
import type { Mesh, Scene } from "@babylonjs/core";
import { readSdf } from "@molcrafts/molvis-core/molrs";
import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import { MolvisApp } from "../../src/app";
import { Artist } from "../../src/artist";
import { buildAtomBuffers } from "../../src/artist/atom_buffer";
import { buildBondBuffers } from "../../src/artist/bond_buffer";
import { StyleManager } from "../../src/artist/style_manager";
import { CommandManager } from "../../src/commands/manager";
import { EventEmitter } from "../../src/events";
import { ModeType } from "../../src/mode/base";
import { SelectMode } from "../../src/mode/select";
import { SelectModifier } from "../../src/modifiers/SelectModifier";
import { ModifierPipeline } from "../../src/pipeline";
import { SelectionMask } from "../../src/pipeline/types";
import { SceneIndex } from "../../src/scene_index";
import { SelectionManager } from "../../src/selection_manager";

rstest.mock("../../src/dom_helpers", () => ({}));
rstest.mock("../../src/ui/manager", () => ({}));

const aspirin = readFileSync(
  new URL("../../../docs/assets/aspirin.sdf", import.meta.url),
  "utf8",
);

// Use the actual keyboard handler, frame layers, edit pool and history.
// Skip DOM construction and GPU uploads.
function fixture(atoms: number[], bonds: number[], expression?: string) {
  const frame = readSdf(aspirin);
  const sceneIndex = new SceneIndex();
  const selectionManager = new SelectionManager(sceneIndex);
  const styles = new StyleManager({} as Scene);
  const atomBlock = frame.get("atoms");
  const bondBlock = frame.get("bonds");
  const atomData = buildAtomBuffers(atomBlock, styles, 1);
  const bondData = buildBondBuffers(
    bondBlock,
    atomBlock,
    atomData.buffers.get("instanceColor")!,
    2,
  )!;
  sceneIndex.registerAtomFrame({
    frame,
    block: atomBlock,
    mesh: { uniqueId: 1 } as Mesh,
    ...atomData,
  });
  sceneIndex.registerBondFrame({
    frame,
    block: bondBlock,
    mesh: { uniqueId: 2 } as Mesh,
    ...bondData,
  });
  const active = new SelectModifier(
    "Alpha",
    expression ?? atoms,
    "replace",
    bonds,
  );
  const pipeline = new ModifierPipeline();
  pipeline.addModifier(active);
  const canvas = { matches: (selector: string) => selector === ":hover" };
  const scene = { getEngine: () => ({ getRenderingCanvas: () => canvas }) };
  const app: MolvisApp = Object.assign(Object.create(MolvisApp.prototype), {
    _config: {},
    _system: { frame },
    _world: { sceneIndex, selectionManager, scene },
    _styleManager: styles,
    _activeSelectionId: active.id,
    _modifierPipeline: pipeline,
    _writeLiveInFlight: Promise.resolve(),
    _lastSelectionSet: new Map([
      [active.id, SelectionMask.fromIndices(atomBlock.nRows, atoms)],
    ]),
    events: new EventEmitter(),
  });
  const history = new CommandManager(app);
  Object.assign(app, {
    commandManager: history,
    artist: Object.assign(Object.create(Artist.prototype), {
      app,
      ensureShadersForVisibleGeometry: async () => {},
      applySceneIndexToMeshes: () => {},
    }),
  });
  const mode: SelectMode = Object.assign(Object.create(SelectMode.prototype), {
    _app: app,
  });
  const keyDown = mode["createKeyboardHandler"]();
  const press = (key: string) =>
    keyDown({ key, preventDefault() {} } as KeyboardEvent);
  selectionManager.apply({ type: "replace", atoms, bonds });
  return { app, press, sceneIndex, history, active, frame };
}

function snapshot(index: SceneIndex) {
  const { atoms, bonds } = index.metaRegistry;
  return {
    atoms: [...atoms.getAllIds()].map((id) => atoms.getMeta(id)),
    bonds: [...bonds.getAllIds()].map((id) => bonds.getMeta(id)),
  };
}

describe("Select mode Delete / Backspace", () => {
  let kit: ReturnType<typeof fixture>;
  afterEach(() => kit.frame.free());

  it("Delete removes two adjacent aspirin atoms, their incident bonds and an extra double bond in one step", async () => {
    kit = fixture([2, 10, 99], [4, 5, 99]);
    const { app, sceneIndex, history, press, active } = kit;
    const before = snapshot(sceneIndex);
    const changes = rstest.fn();
    app.events.on("history-change", changes);
    await press("Delete");
    expect(changes).toHaveBeenCalledTimes(1);
    expect(app.activeSelectionIsNonEmpty()).toBe(false);
    expect(app.selectionSet.get(active.id)?.count()).toBe(0);
    expect(active.selectionSource).toEqual([]);
    expect(active.selectedBondIds).toEqual([]);
    const after = snapshot(sceneIndex);
    expect(after.atoms).toEqual(
      before.atoms.filter((a) => ![2, 10].includes(a!.atomId)),
    );
    expect(after.bonds).toEqual(
      before.bonds.filter((b) => ![2, 4, 5, 9].includes(b!.bondId)),
    );
    expect(sceneIndex.hasUnsavedChanges).toBe(true);
    for (let cycle = 0; cycle < 2; cycle++) {
      expect(sceneIndex.getSelectionKeyForAtom(10)).toBeNull();
      expect(sceneIndex.getSelectionKeysForBond(4)).toEqual([]);
      expect(sceneIndex.topology.ecount()).toBe(17);
      expect(await history.undo()).toBe(true);
      expect(history.canUndo()).toBe(false);
      await press("Delete");
      expect(history.canRedo()).toBe(true);
      expect(snapshot(sceneIndex)).toEqual(before);
      expect(sceneIndex.getSelectionKeysForBond(4)).toHaveLength(2);
      expect(sceneIndex.topology.ecount()).toBe(21);
      expect(await history.redo()).toBe(true);
      expect(snapshot(sceneIndex)).toEqual(after);
    }
  });

  it("Backspace removes only selected bonds and keeps their atoms", async () => {
    kit = fixture([], [4, 5]);
    const { press, sceneIndex, history } = kit;
    const before = snapshot(sceneIndex);
    await press("Backspace");
    expect(snapshot(sceneIndex).atoms).toEqual(before.atoms);
    expect(sceneIndex.topology.ecount()).toBe(19);
    expect(await history.undo()).toBe(true);
    expect(snapshot(sceneIndex)).toEqual(before);
  });

  it("deletes a sparse edit atom without saving it or overwriting a derived selection", async () => {
    kit = fixture([42], [], "element N");
    const { press, sceneIndex, history, active, app } = kit;
    const atom = { atomId: 42, element: "N", position: { x: 1, y: 2, z: 3 } };
    sceneIndex.createAtom(atom, new Map());
    await press("Delete");
    expect(sceneIndex.metaRegistry.atoms.getMeta(42)).toBeNull();
    expect(active.selectionSource).toBe("element N");
    expect(app.activeSelectionId).not.toBe(active.id);
    expect(app.activeSelectionIsNonEmpty()).toBe(false);
    expect(await history.undo()).toBe(true);
    expect(sceneIndex.metaRegistry.atoms.getMeta(42)).toMatchObject(atom);
  });

  it("skips empty and stale selections without a dirty scene or history", async () => {
    kit = fixture([99], [88]);
    const { press, sceneIndex, history, app } = kit;
    await press("Delete");
    expect(app.activeSelectionIsNonEmpty()).toBe(false);
    await press("Delete");
    expect(history.canUndo()).toBe(false);
    expect(sceneIndex.hasUnsavedChanges).toBe(false);
  });

  it("keeps a viewer restricted to View and Select read-only", async () => {
    kit = fixture([10], []);
    const { app, press, history, sceneIndex } = kit;
    app.config.enabledModes = [ModeType.View, ModeType.Select];
    await press("Delete");
    expect(history.canUndo()).toBe(false);
    expect(sceneIndex.topology.vcount()).toBe(21);
    expect(app.pendingAtomCount).toBe(1);
  });
});
