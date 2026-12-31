import { Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { CommandManager } from "../../src/commands/manager";
import { commands } from "../../src/commands/registry";
import { SelectAtomByIdCommand } from "../../src/commands/selection";
import { EventEmitter } from "../../src/events";
import { SceneIndex } from "../../src/scene_index";
import {
  SelectionManager,
  type SelectionState,
} from "../../src/selection_manager";
import { RPCRouter } from "../../src/transport/rpc/router";

function water() {
  const frame = new Frame();
  const atoms = frame.createBlock("atoms");
  atoms.set("element", ["O", "H", "H"]);
  atoms.set("x", new Float64Array([0, 0.957, -0.24]));
  atoms.set("y", new Float64Array([0, 0, 0.927]));
  atoms.set("z", new Float64Array(3));
  const bonds = frame.createBlock("bonds");
  bonds.set("atomi", new BigUint64Array([0n, 0n]));
  bonds.set("atomj", new BigUint64Array([1n, 2n]));
  const sceneIndex = new SceneIndex();
  sceneIndex.metaRegistry.atoms.setFrame(frame);
  sceneIndex.metaRegistry.bonds.setFrame(frame);
  const sm = new SelectionManager(sceneIndex);
  sm.setHighlightColor("#ffaa00");
  sm.apply({ type: "replace", atoms: [0, 1], bonds: [0] });
  const events: SelectionState[] = [];
  sm.on("selection-change", (state) => events.push(state));
  const writes: SelectionState[] = [];
  const app = {
    frame,
    events: new EventEmitter(),
    world: { sceneIndex, selectionManager: sm },
    execute: (name: string, args: unknown) => commands.execute(name, app, args),
    writeLiveSelectionToActive: async () => {
      writes.push(sm.getState());
    },
  } as unknown as MolvisApp;
  return { app, frame, sm, events, writes };
}

describe("select_atoms", () => {
  it("replaces once and restores atoms, bonds and highlight on each undo", () => {
    const { app, frame, sm, events } = water();
    const history = new CommandManager(app);
    const before = sm.getState();
    const ids = [2, 1, 2];
    history.execute(new SelectAtomByIdCommand(app, { ids }));
    ids.length = 0;
    const after = {
      atoms: new Set([2, 1]),
      bonds: new Set(),
      highlightColor: null,
    };
    for (let i = 0; i < 2; i++) {
      history.undo();
      history.redo();
    }
    expect(events).toHaveLength(5);
    events.forEach((state, i) => {
      expect(state).toEqual({
        ...(i % 2 ? before : after),
        revision: before.revision + i + 1,
      });
    });
    frame.free();
  });

  it("rejects invalid and deleted IDs before changing either set", () => {
    const { app, frame, sm, events } = water();
    app.world.sceneIndex.metaRegistry.atoms.removeEdit(2);
    const before = sm.getState();
    for (const id of [2, 99, -1, 0.5, NaN, Infinity]) {
      expect(() => app.execute("select_atoms", { ids: [0, id] })).toThrow(
        String(id),
      );
    }
    expect(events).toHaveLength(0);
    expect(sm.getState()).toEqual(before);
    frame.free();
  });

  it("select_atoms and selection.select_atoms export water subsets and clear with []", async () => {
    const { app, frame, events, writes } = water();
    const router = new RPCRouter(app);
    const select = (ids: number[]) =>
      router.execute({
        jsonrpc: "2.0",
        id: 1,
        method: "selection.select_atoms",
        params: { ids },
      });
    async function checkExport(count: number) {
      const result = await app.execute<Record<string, never>, { frame: Frame }>(
        "get_selected",
        {},
      );
      const selected = result.frame;
      expect(selected.has("atoms") ? selected.get("atoms").nRows : 0).toBe(
        count,
      );
      expect(selected.has("bonds")).toBe(false);
      selected.free();
    }

    app.execute("select_atoms", { ids: 0 });
    await checkExport(1);
    for (const id of [-3, 1.5, 99]) {
      const reply = await select([1, id]);
      expect(reply.content.error?.message).toContain(String(id));
    }
    expect(writes).toHaveLength(0);
    expect(events).toHaveLength(1);
    const reply = await select([1, 2, 1]);
    expect(reply.content.result).toEqual({
      success: true,
      atom_ids: [1, 2],
      bond_ids: [],
    });
    await checkExport(2);
    const cleared = await select([]);
    expect(cleared.content.result).toEqual({
      success: true,
      atom_ids: [],
      bond_ids: [],
    });
    await checkExport(0);
    expect(events.map((state) => [...state.atoms])).toEqual([[0], [1, 2], []]);
    expect(writes).toEqual(events.slice(1));
    frame.free();
  });
});
