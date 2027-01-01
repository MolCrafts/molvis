import { describe, expect, it, rstest } from "@rstest/core";
import "../../setup_wasm";
import { DrawAtomModifier } from "../../../src/pipeline/draw_atom";
import { RPCRouter } from "../../../src/transport/rpc/router";
import { liveApp } from "../../live_app";

rstest.mock("../../../src/dom_helpers", () => ({}));
rstest.mock("../../../src/ui/manager", () => ({}));
rstest.mock("../../../src/artist/material_factory", () => ({
  createImpostorMaterial: () => null,
  compileShaderMaterial: async () => {},
}));

// Keep the real commit, pipeline, highlight projection and manual writer.
// Only the browser and GPU need to be absent.
async function editedScene() {
  const app = liveApp();
  const { sceneIndex, selection } = app.primary;
  app.primary.pipeline.addModifier(new DrawAtomModifier());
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
  selection.replaceAtomsByIds([0]);
  await app.writeLiveSelectionToActive();
  insert(9, "O"); // Becomes row 1 when the pending edit is saved.
  return app;
}

describe("selection.select_by_expression with a pending scene edit", () => {
  it("rejects invalid requests without remapping the live selection", async () => {
    const app = await editedScene();
    const router = new RPCRouter(app);
    const selection = app.primary.selection;
    selection.selectAtomsByIds([9]);
    const before = selection.getState();
    for (const [expression, op, message] of [
      ["all", "subtract", "subtract"],
      ["element ==", "replace", "expression"],
      ["first > 0", "add", "first"],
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
    ["replace", "none", []],
    ["replace", "element O", [1]],
    ["add", "x > 5", [0, 1]],
    ["remove", "element C", []],
    ["toggle", "all", [1]],
    ["add", "none", [0]],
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
        live: [...app.primary.selection.getSelectedAtomIds()],
        region: app.selectionSet.get(app.activeSelectionId ?? "")?.getIndices(),
      }).toEqual({
        reply: { success: true, atom_ids: expected, bond_ids: [] },
        live: expected,
        region: expected,
      });
    });
  }
});
