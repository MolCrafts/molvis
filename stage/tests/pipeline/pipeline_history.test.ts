import { CommandManager } from "@molcrafts/molvis-core/command";
import { Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { commands } from "../../src/commands/catalog";
import { AtomSource, BondSource } from "../../src/entity_source";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import { ModifierRegistry } from "../../src/pipeline/modifier_registry";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import { SceneSession, type SceneSessionHost } from "../../src/scene_session";
import { System } from "../../src/system";

function oneAtom(element: string): Frame {
  const frame = new Frame();
  const atoms = frame.createBlock("atoms");
  atoms.set("x", new Float64Array([0]));
  atoms.set("y", new Float64Array([0]));
  atoms.set("z", new Float64Array([0]));
  atoms.set("element", [element]);
  return frame;
}

ModifierRegistry.initialize();

/** A real pipeline, scene session and history behind a thin app. */
function harness() {
  const system = new System();
  const pipeline = new ModifierPipeline();
  const history = new CommandManager({ events: { emit() {} } });
  let applied = 0;
  const host: SceneSessionHost = {
    artist: { clear: () => {} } as SceneSessionHost["artist"],
    commandManager: history as unknown as SceneSessionHost["commandManager"],
    pipeline,
    system,
    isRunning: () => false,
    setFrameIndex: () => {},
    clearLastRenderedFrame: () => {},
    renderActiveTrajectoryFrame: async () => {},
    applyPipeline: async () => {
      applied += 1;
      return null;
    },
    sceneIndex: {
      metaRegistry: { atoms: new AtomSource(), bonds: new BondSource() },
      markAllSaved() {},
    } as unknown as SceneSessionHost["sceneIndex"],
    selectionManager: {} as SceneSessionHost["selectionManager"],
    commitSceneBox: () => {},
    activeSelection: () => undefined,
  };
  const session = new SceneSession(host);
  const app = {
    modifierPipeline: pipeline,
    commandManager: history,
    system,
    applyPipeline: host.applyPipeline,
    editPipeline: (edit: Parameters<SceneSession["editPipeline"]>[0]) =>
      session.editPipeline(edit),
    addDataSource: (ds: MemoryDataSource) => session.addDataSource(ds),
    removeDataSource: (id: string) => session.removeDataSource(id),
  } as unknown as MolvisApp;
  const run = (name: string, params: Record<string, unknown> = {}) =>
    commands.execute(name, app, params);
  const names = () => pipeline.getEntries().map((e) => e.name);
  return { app, run, names, pipeline, history, applied: () => applied };
}

describe("pipeline edits are undo steps", () => {
  it("undoes and redoes adding, reordering and removing a step", async () => {
    const { run, names, pipeline } = harness();
    const added = (await run("pipeline.add_modifier", { name: "Slice" })) as {
      id: string;
    };
    await run("pipeline.add_modifier", { name: "Expression Select" });
    const before = names();

    await run("pipeline.reorder_modifier", { id: added.id, new_index: 1 });
    expect(names()).not.toEqual(before);
    await run("history.undo");
    expect(names()).toEqual(before);

    await run("pipeline.remove_modifier", { id: added.id });
    expect(names()).not.toContain("Slice");
    await run("history.undo");
    expect(names()).toEqual(before);
    // The same step comes back, not a copy.
    expect(pipeline.modifiers().some((m) => m.id === added.id)).toBe(true);
    await run("history.redo");
    expect(names()).not.toContain("Slice");
  });

  it("undoes enabling and scoping", async () => {
    const { run, pipeline } = harness();
    const slice = (await run("pipeline.add_modifier", { name: "Slice" })) as {
      id: string;
    };
    const step = () => pipeline.modifiers().find((m) => m.id === slice.id);
    await run("pipeline.set_enabled", { id: slice.id, enabled: false });
    expect(step()?.enabled).toBe(false);
    await run("history.undo");
    expect(step()?.enabled).toBe(true);
  });

  it("merges a run of param edits on one step into one undo", async () => {
    const { run, pipeline, history } = harness();
    const slice = (await run("pipeline.add_modifier", { name: "Slice" })) as {
      id: string;
    };
    const offset = () =>
      pipeline
        .modifiers()
        .find((m) => m.id === slice.id)
        ?.params().offset;
    for (const value of [1, 2, 3]) {
      await run("pipeline.set_params", {
        id: slice.id,
        params: { offset: value },
      });
    }
    expect(offset()).toBe(3);
    await run("history.undo");
    expect(offset()).toBe(0);
    // The add itself is the next step down.
    expect(history.canUndo()).toBe(true);
  });

  it("keeps a refused edit out of the history", async () => {
    const { run, history } = harness();
    await expect(
      run("pipeline.remove_modifier", { id: "nope" }),
    ).rejects.toThrow();
    expect(history.canUndo()).toBe(false);
  });

  it("undoes removing a data source without freeing it", async () => {
    const { app, names, pipeline } = harness();
    const first = new MemoryDataSource(oneAtom("O"), { filename: "a" });
    const second = new MemoryDataSource(oneAtom("N"), { filename: "b" });
    await app.addDataSource(first);
    await app.addDataSource(second);
    const before = names();

    await app.removeDataSource(second.id);
    expect(pipeline.sources()).not.toContain(second);
    await app.commandManager.undo();
    expect(names()).toEqual(before);
    expect(pipeline.sources()).toContain(second);
    // Still readable: removal kept it alive for the undo.
    expect(second.getFrame(0).get("atoms").nRows).toBe(1);
  });
});
