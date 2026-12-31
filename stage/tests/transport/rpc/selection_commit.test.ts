import { describe, expect, it, rstest } from "@rstest/core";
import "../../setup_wasm";
import { MolvisApp } from "../../../src/app";
import { EventEmitter } from "../../../src/events";
import { ModifierPipeline, PipelineEvents } from "../../../src/pipeline";
import { DrawAtomModifier } from "../../../src/pipeline/draw_atom";
import { SceneIndex } from "../../../src/scene_index";
import { SelectionManager } from "../../../src/selection_manager";
import { System } from "../../../src/system";
import { RPCRouter } from "../../../src/transport/rpc/router";

rstest.mock("../../../src/dom_helpers", () => ({}));
rstest.mock("../../../src/ui/manager", () => ({}));

// Keep the real commit, pipeline, highlight projection and manual writer.
// Only the browser and GPU need to be absent.
async function editedScene() {
  const sceneIndex = new SceneIndex();
  const selectionManager = new SelectionManager(sceneIndex);
  const pipeline = new ModifierPipeline();
  pipeline.addModifier(new DrawAtomModifier());
  const app: MolvisApp = Object.assign(Object.create(MolvisApp.prototype), {
    _world: {
      sceneIndex,
      selectionManager,
      highlighter: { discardSavedOriginals() {}, invalidateAndRebuild() {} },
    },
    artist: {
      drawAtoms() {},
      atomMesh: { setEnabled() {} },
      applySceneIndexToMeshes() {},
      applySliceMaskIfPresent() {},
    },
    _system: new System(),
    _modifierPipeline: pipeline,
    _lastSelectionSet: new Map(),
    _activeSelectionId: null,
    _writeLiveInFlight: Promise.resolve(),
    events: new EventEmitter(),
  });
  pipeline.on(PipelineEvents.COMPUTED, ({ context }) => {
    Object.assign(app, { _lastSelectionSet: new Map(context.selectionSet) });
  });
  function insert(atomId: number, element: string) {
    sceneIndex.metaRegistry.atoms.setEdit(atomId, {
      type: "atom",
      atomId,
      element,
      position: { x: atomId, y: 0, z: 0 },
    });
    sceneIndex.markAllUnsaved();
  }

  insert(0, "C");
  await app.commitScene();
  selectionManager.replaceAtomsByIds([0]);
  await app.writeLiveSelectionToActive();
  insert(9, "O"); // Becomes row 1 when the pending edit is saved.
  return app;
}

describe("selection.select_by_expression with a pending scene edit", () => {
  it("rejects invalid requests without remapping the live selection", async () => {
    const app = await editedScene();
    const router = new RPCRouter(app);
    const selection = app.world.selectionManager;
    selection.selectAtomsByIds([9]);
    const before = selection.getState();
    for (const [expression, op, message] of [
      ["true", "subtract", "subtract"],
      ["element ===", "replace", "element ==="],
      ["id === 0 ? atom.first() : atom.last()", "add", "first"],
    ]) {
      const { content } = await router.execute({
        jsonrpc: "2.0",
        id: 1,
        method: "selection.select_by_expression",
        params: { expression, op },
      });
      expect(content.error?.code).toBe(-32602);
      expect(content.error?.message).toContain(message);
      expect(selection.getState()).toEqual(before);
    }
  });

  for (const [op, expression, expected] of [
    ["replace", "false", []],
    ["replace", "id === 9", [1]],
    ["add", "element === 'O'", [0, 1]],
    ["remove", "element === 'C'", []],
    ["toggle", "true", [1]],
    ["add", "false", [0]],
  ] as const) {
    it(`persists ${op} (${expression}) across a full rebuild`, async () => {
      const app = await editedScene();
      const { content } = await new RPCRouter(app).execute({
        jsonrpc: "2.0",
        id: 1,
        method: "selection.select_by_expression",
        params: { expression, op },
      });
      expect(content.error).toBeUndefined();
      expect({
        reply: content.result,
        live: [...app.world.selectionManager.getSelectedAtomIds()],
        region: app.selectionSet.get(app.activeSelectionId ?? "")?.getIndices(),
      }).toEqual({
        reply: { success: true, atom_ids: expected, bond_ids: [] },
        live: expected,
        region: expected,
      });
    });
  }
});
