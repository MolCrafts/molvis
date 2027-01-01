import { Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it, rstest } from "@rstest/core";
import "../setup_wasm";
import {
  getSelectedCommand,
  SelectAtomByIdCommand,
} from "../../src/commands/selection";
import { AssignColorModifier } from "../../src/modifiers/AssignColorModifier";
import { SelectModifier } from "../../src/modifiers/SelectModifier";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import { DrawAtomModifier } from "../../src/pipeline/draw_atom";
import type { SelectionState } from "../../src/selection_manager";
import { RPCRouter } from "../../src/transport/rpc/router";
import { liveApp } from "../live_app";

rstest.mock("../../src/dom_helpers", () => ({}));
rstest.mock("../../src/ui/manager", () => ({}));
rstest.mock("../../src/artist/material_factory", () => ({
  createImpostorMaterial: () => null,
  compileShaderMaterial: async () => {},
}));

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
  const app = liveApp();
  const { system, selection: sm, sceneIndex, pipeline } = app.primary;
  const source = new MemoryDataSource(frame);
  pipeline.addSource(source);
  system.trajectory = source.trajectory;
  sceneIndex.metaRegistry.atoms.setFrame(frame);
  sceneIndex.metaRegistry.bonds.setFrame(frame);
  sm.setHighlightColor("#ffaa00");
  sm.apply({ type: "replace", atoms: [0, 1], bonds: [0] });
  const events: SelectionState[] = [];
  sm.on("selection-change", (state) => events.push(state));
  const router = new RPCRouter(app);
  const select = (ids: number[]) =>
    router.execute({
      jsonrpc: "2.0",
      id: 1,
      method: "selection.select_atoms",
      params: { ids },
    });
  return { app, frame, sm, events, select, pipeline };
}

function waterWithPipeline(scenario: string) {
  const fixture = water();
  const { app, pipeline } = fixture;
  const active = new SelectModifier("region", [0, 1], "replace", [0]);
  pipeline.addModifier(active);
  if (scenario === "color consumer") {
    const color = new AssignColorModifier();
    color.selectionScopeId = active.id;
    pipeline.addModifier(color);
  }
  pipeline.addModifier(new DrawAtomModifier());
  if (scenario === "unsaved edit") {
    const { sceneIndex } = app.primary;
    sceneIndex.metaRegistry.atoms.setAttribute(2, "x", -0.5);
    sceneIndex.markAllUnsaved();
  }
  Object.assign(app, { _activeSelectionId: active.id });
  return fixture;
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
          const { frame: selected } = getSelectedCommand(app);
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

  it("ends on the saved IDs when a consumer redraws sparse edits", async () => {
    const { app, events, select, pipeline } =
      waterWithPipeline("color consumer");
    try {
      const scene = app.primary.sceneIndex;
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
      // Saving the edit renumbers the pick in a second event.
      expect(events.map((state) => [...state.atoms])).toEqual([
        [10, 0],
        [3, 0],
      ]);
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
    const { app, sm, events } = water();
    const history = app.commandManager;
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
  });

  it("rejects invalid and deleted IDs before changing either set", () => {
    const { app, sm, events } = water();
    app.primary.sceneIndex.metaRegistry.atoms.removeEdit(2);
    const before = sm.getState();
    for (const id of [2, 99, -1, 0.5, NaN, Infinity]) {
      expect(() =>
        new SelectAtomByIdCommand(app, { ids: [0, id] }).do(),
      ).toThrow(String(id));
    }
    expect(events).toHaveLength(0);
    expect(sm.getState()).toEqual(before);
  });
});
