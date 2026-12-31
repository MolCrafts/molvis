import { Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it, rstest } from "@rstest/core";
import "../setup_wasm";
import { MolvisApp } from "../../src/app";
import { CommandManager } from "../../src/commands/manager";
import { commands } from "../../src/commands/registry";
import { SelectAtomByIdCommand } from "../../src/commands/selection";
import { EventEmitter } from "../../src/events";
import { AssignColorModifier } from "../../src/modifiers/AssignColorModifier";
import { SelectModifier } from "../../src/modifiers/SelectModifier";
import { ModifierPipeline, PipelineEvents } from "../../src/pipeline";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import { DrawAtomModifier } from "../../src/pipeline/draw_atom";
import { SceneIndex } from "../../src/scene_index";
import {
  SelectionManager,
  type SelectionState,
} from "../../src/selection_manager";
import { System } from "../../src/system";
import { RPCRouter } from "../../src/transport/rpc/router";

rstest.mock("../../src/dom_helpers", () => ({}));
rstest.mock("../../src/ui/manager", () => ({}));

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

// Keep the manual selection write and pipeline rebuild real. Only the
// browser host and GPU are absent.
function waterWithPipeline(scenario: string) {
  const { app: fixture, frame, sm, events } = water();
  const pipeline = new ModifierPipeline();
  const source = new MemoryDataSource(frame);
  pipeline.addSource(source);
  const system = new System();
  system.trajectory = source.trajectory;
  const active = new SelectModifier("region", [0, 1], "replace", [0]);
  pipeline.addModifier(active);
  if (scenario === "color consumer") {
    const color = new AssignColorModifier();
    color.selectionScopeId = active.id;
    pipeline.addModifier(color);
  }
  pipeline.addModifier(new DrawAtomModifier());
  const { sceneIndex } = fixture.world;
  if (scenario === "unsaved edit") {
    sceneIndex.metaRegistry.atoms.setAttribute(2, "x", -0.5);
    sceneIndex.markAllUnsaved();
  }
  const app: MolvisApp = Object.assign(Object.create(MolvisApp.prototype), {
    commands,
    events: fixture.events,
    _system: system,
    _world: {
      sceneIndex,
      selectionManager: sm,
      highlighter: { discardSavedOriginals() {}, invalidateAndRebuild() {} },
    },
    artist: {
      drawAtoms(next: Frame) {
        sceneIndex.metaRegistry.atoms.setFrame(next);
      },
      atomMesh: { setEnabled() {} },
      applySceneIndexToMeshes() {},
      applySliceMaskIfPresent() {},
    },
    _modifierPipeline: pipeline,
    _activeSelectionId: active.id,
    _lastSelectionSet: new Map(),
    _writeLiveInFlight: Promise.resolve(),
  });
  pipeline.on(PipelineEvents.COMPUTED, ({ context }) => {
    Object.assign(app, { _lastSelectionSet: new Map(context.selectionSet) });
  });
  const router = new RPCRouter(app);
  const select = (ids: number[]) =>
    router.execute({
      jsonrpc: "2.0",
      id: 1,
      method: "selection.select_atoms",
      params: { ids },
    });
  return { app, events, select, pipeline, sm };
}

describe("canvas selection with a color consumer", () => {
  for (const [second, bonds] of [
    [0, [1]],
    [1, []],
  ] as const) {
    it(`projects the active highlight after picking atoms 2 and ${second}`, async () => {
      const { app, pipeline, sm } = waterWithPipeline("color consumer");
      try {
        const active = pipeline
          .modifiers()
          .find((m) => m.id === app.activeSelectionId);
        if (!active) throw new Error("Missing active selection");
        active.highlightColor = "#8844cc";
        await app.applyPipeline({ changeKind: "full" });

        // Select mode: click empty space, pick atom 2, then Ctrl-click another.
        sm.apply({ type: "clear" });
        await app.writeLiveSelectionToActive();
        sm.apply({ type: "replace", atoms: [2] });
        await app.writeLiveSelectionToActive();
        sm.apply({ type: "toggle", atoms: [second] });
        await app.writeLiveSelectionToActive();

        const state = sm.getState();
        expect({
          atoms: state.atoms,
          bonds: state.bonds,
          color: state.highlightColor,
        }).toEqual({
          atoms: new Set([2, second]),
          bonds: new Set(bonds),
          color: "#8844cc",
        });
      } finally {
        pipeline.clear();
      }
    });
  }
});

describe("select_atoms", () => {
  for (const scenario of [
    "manual selection",
    "color consumer",
    "unsaved edit",
  ]) {
    for (const ids of [[0, 2, 2], [2], []]) {
      it(`RPC persists [${ids}] in one event with ${scenario}`, async () => {
        const { app, events, select, pipeline } = waterWithPipeline(scenario);
        try {
          const reply = await select(ids);
          expect(reply.content.error).toBeUndefined();
          const { frame: selected } = await app.execute<
            Record<string, never>,
            { frame: Frame }
          >("get_selected", {});
          const count = selected.has("atoms") ? selected.get("atoms").nRows : 0;
          selected.free();
          const atoms = [...new Set(ids)];
          expect({
            events: events.map((s) => ({
              atoms: [...s.atoms],
              bonds: [...s.bonds],
            })),
            reply: reply.content.result,
            exported: count,
          }).toEqual({
            events: [{ atoms, bonds: [] }],
            reply: { success: true, atom_ids: atoms, bond_ids: [] },
            exported: atoms.length,
          });
        } finally {
          pipeline.clear();
        }
      });
    }
  }

  it("publishes only the saved IDs when a consumer redraws sparse edits", async () => {
    const { app, events, select, pipeline } =
      waterWithPipeline("color consumer");
    try {
      const scene = app.world.sceneIndex;
      scene.metaRegistry.atoms.setEdit(10, {
        type: "atom",
        atomId: 10,
        element: "He",
        position: { x: 5, y: 0, z: 0 },
      });
      scene.markAllUnsaved();
      const reply = await select([10, 0, 10]);
      expect(reply.content.result).toEqual({
        success: true,
        atom_ids: [3, 0],
        bond_ids: [],
      });
      expect(events.map((state) => [...state.atoms])).toEqual([[3, 0]]);
      expect(scene.metaRegistry.atoms.getMeta(3)?.element).toBe("He");
    } finally {
      pipeline.clear();
    }
  });

  it("RPC rejects invalid IDs before persisting an unsaved edit", async () => {
    const { sm, select, pipeline, events } = waterWithPipeline("unsaved edit");
    try {
      const before = sm.getState();
      for (const id of [-3, 1.5, 99]) {
        const reply = await select([1, id]);
        expect(reply.content.error?.message).toContain(String(id));
        expect(sm.getState()).toEqual(before);
        expect(events).toHaveLength(0);
      }
    } finally {
      pipeline.clear();
    }
  });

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
