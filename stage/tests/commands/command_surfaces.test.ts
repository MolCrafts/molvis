import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { commands } from "../../src/commands/catalog";
import {
  commandForKey,
  formatShortcut,
  matchesShortcut,
  paletteCommands,
} from "../../src/commands/shortcut";
import { SceneIndex } from "../../src/scene_index";

/** A key event off macOS, where `Mod` is Ctrl. */
function key(k: string, mods: { ctrl?: boolean; shift?: boolean } = {}) {
  return {
    key: k,
    ctrlKey: mods.ctrl ?? false,
    metaKey: false,
    shiftKey: mods.shift ?? false,
    altKey: false,
  };
}

describe("shortcuts come from the registry", () => {
  it("matches a chord exactly", () => {
    expect(matchesShortcut("Mod+Z", key("z", { ctrl: true }))).toBe(true);
    expect(matchesShortcut("Mod+Z", key("Z", { ctrl: true }))).toBe(true);
    expect(
      matchesShortcut("Mod+Z", key("z", { ctrl: true, shift: true })),
    ).toBe(false);
    expect(matchesShortcut("Mod+Z", key("z"))).toBe(false);
  });

  it("finds the command bound to a chord", () => {
    expect(commandForKey(commands, key("z", { ctrl: true }))).toBe(
      "history.undo",
    );
    expect(commandForKey(commands, key("z", { ctrl: true, shift: true }))).toBe(
      "history.redo",
    );
    expect(commandForKey(commands, key("s", { ctrl: true }))).toBe(
      "scene.commit",
    );
    expect(commandForKey(commands, key("q", { ctrl: true }))).toBeNull();
  });

  it("formats a chord for the platform", () => {
    expect(formatShortcut("Mod+Shift+Z")).toBe("Ctrl+Shift+Z");
  });

  it("describes a command with its shortcut", () => {
    expect(commands.describe("history.redo")).toMatchObject({
      name: "history.redo",
      shortcut: "Mod+Shift+Z",
    });
  });
});

describe("the palette comes from the registry", () => {
  it("lists runnable commands, marking those unavailable now", () => {
    let canUndo = false;
    const app = {
      commandManager: { canUndo: () => canUndo, canRedo: () => false },
      system: { frame: null },
      world: { sceneIndex: new SceneIndex() },
    } as unknown as MolvisApp;
    const listed = paletteCommands(commands, app);
    const undo = listed.find((c) => c.name === "history.undo");
    expect(undo).toMatchObject({ title: "Undo", available: false });
    // Nothing loaded: nothing to save.
    expect(listed.find((c) => c.name === "scene.commit")?.available).toBe(
      false,
    );
    expect(listed.map((c) => c.name)).toContain("camera.reset");
    // A command with a required param cannot run from the palette.
    expect(listed.map((c) => c.name)).not.toContain("scene.seek_frame");
    canUndo = true;
    expect(
      paletteCommands(commands, app).find((c) => c.name === "history.undo")
        ?.available,
    ).toBe(true);
  });

  it("offers Save for a working-tree stamp while the pipeline frame is empty", () => {
    // scene.draw_frame places atoms in the edit working tree only; that tree
    // is exactly what Save writes, so Save must not wait for a pipeline frame.
    const sceneIndex = new SceneIndex();
    sceneIndex.meshRegistry.registerAtomLayer({ uniqueId: 1 } as never);
    sceneIndex.meshRegistry.getAtomState()!.append(0, new Map());
    const app = {
      commandManager: { canUndo: () => true, canRedo: () => false },
      system: { frame: null },
      world: { sceneIndex },
    } as unknown as MolvisApp;

    const save = paletteCommands(commands, app).find(
      (c) => c.name === "scene.commit",
    );

    expect(save?.available).toBe(true);
  });

  it("undo and redo are commands", async () => {
    const calls: string[] = [];
    const app = {
      commandManager: {
        undo: () => calls.push("undo"),
        redo: () => calls.push("redo"),
      },
    } as unknown as MolvisApp;
    await commands.execute("history.undo", app);
    await commands.execute("history.redo", app);
    expect(calls).toEqual(["undo", "redo"]);
  });
});
