import { setImmediate } from "node:timers/promises";
import { describe, expect, it } from "@rstest/core";
import "../../setup_wasm";
import type { MolvisApp } from "../../../src/app";
import { SceneIndex } from "../../../src/scene_index";
import { SelectionManager } from "../../../src/selection_manager";
import { RPCRouter } from "../../../src/transport/rpc/router";

function selectionScene(elements = ["C", "O", "H"]) {
  const scene = new SceneIndex();
  for (const [id, element] of elements.entries()) {
    scene.metaRegistry.atoms.setEdit(id, {
      type: "atom",
      atomId: id,
      element,
      position: { x: id, y: 0, z: 0 },
    });
  }
  const selectionManager = new SelectionManager(scene);
  const writes: number[] = [];
  const router = new RPCRouter({
    world: { selectionManager },
    async writeLiveSelectionToActive() {
      await setImmediate();
      writes.push(selectionManager.getState().revision);
    },
  } as unknown as MolvisApp);
  async function select(expression: string, op?: string) {
    const { content } = await router.execute({
      jsonrpc: "2.0",
      id: 1,
      method: "selection.select_by_expression",
      params: { expression, op },
    });
    return content;
  }
  return { selectionManager, writes, select };
}

describe("selection.select_by_expression", () => {
  it("waits for the manual region and reports the entire live selection", async () => {
    const { selectionManager, writes, select } = selectionScene();
    selectionManager.apply({ type: "replace", atoms: [0], bonds: [4] });
    for (const [op, expression, atoms, bonds] of [
      ["add", "element === 'O'", [0, 1], [4]],
      ["remove", "element === 'C'", [1], [4]],
      ["toggle", "id > 0", [2], [4]],
      ["replace", "id === 0", [0], []],
      [undefined, "element === 'O'", [1], []],
    ] as const) {
      const reply = await select(expression, op);
      const state = selectionManager.getState();
      expect(writes.at(-1)).toBe(state.revision);
      expect([...state.atoms]).toEqual(atoms);
      expect([...state.bonds]).toEqual(bonds);
      expect(reply.result).toEqual({
        success: true,
        atom_ids: atoms,
        bond_ids: bonds,
      });
    }
  });

  it("rejects invalid operations, syntax and total evaluation failure before changing selection", async () => {
    const { selectionManager, writes, select } = selectionScene();
    selectionManager.apply({ type: "replace", atoms: [2], bonds: [4] });
    const before = selectionManager.getState();
    for (const [expression, op, message] of [
      ["true", "subtract", "subtract"],
      ["element ===", undefined, "element ==="],
      ["id === 0 ? atom.typo() : atom.later()", "add", "typo"],
    ] as const) {
      const reply = await select(expression, op);
      expect(reply.error?.code).toBe(-32602);
      expect(reply.error?.message).toContain(message);
      expect(selectionManager.getState()).toEqual(before);
    }
    expect(writes).toEqual([]);
  });

  it("skips individual errors even when the only successful evaluation is false", async () => {
    const { select } = selectionScene();
    expect((await select("id === 1 || atom.missing()")).result).toEqual({
      success: true,
      atom_ids: [1],
      bond_ids: [],
    });
    expect((await select("id !== 1 && atom.missing()")).result).toEqual({
      success: true,
      atom_ids: [],
      bond_ids: [],
    });
  });

  it("returns empty lists for no matches and for an empty scene", async () => {
    const empty = { success: true, atom_ids: [], bond_ids: [] };
    expect((await selectionScene().select("element === 'N'")).result).toEqual(
      empty,
    );
    expect((await selectionScene([]).select("atom.missing()")).result).toEqual(
      empty,
    );
  });
});
