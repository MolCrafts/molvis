import { Block, type Frame } from "@molcrafts/molvis-core/molrs";
import { afterEach, beforeEach, describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { SetAttributeCommand } from "../../src/commands/attributes";
import { CommandManager } from "../../src/commands/manager";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { readFrames } from "../../src/io/reader";
import { SceneIndex } from "../../src/scene_index";

describe("SetAttributeCommand", () => {
  let app: MolvisApp;
  let scene: SceneIndex;
  let frame: Frame;

  beforeEach(() => {
    [frame] = readFrames(
      `3
name=water Connct="[0,1,0,2]"
O 0 0 0
H 0.96 0 0
H -0.24 0.93 0
`,
      "water.xyz",
    );
    scene = new SceneIndex();
    scene.metaRegistry.atoms.setFrame(frame);
    scene.metaRegistry.bonds.setFrame(frame);
    app = {
      events: new EventEmitter<MolvisEventMap>(),
      world: { sceneIndex: scene },
    } as MolvisApp;
    Object.assign(app, { commandManager: new CommandManager(app) });
  });

  afterEach(() => frame.free());

  it("restores distinct water atom coordinates on each undo of a scalar edit", () => {
    const ids = [0, 1, 1];
    const xs = () => [0, 1].map((id) => scene.getAttribute("atom", id, "x"));
    const changes: unknown[][] = [];
    app.events.on("history-change", () => changes.push(xs()));
    app.commandManager.execute(
      new SetAttributeCommand(app, { type: "atom", ids, key: "x", value: "2" }),
    );
    ids.length = 0;
    for (let i = 0; i < 2; i++) {
      expect(app.commandManager.undo()).toBe(true);
      expect(xs()).toEqual([0, 0.96]);
      expect(app.commandManager.redo()).toBe(true);
      expect(xs()).toEqual([2, 2]);
    }
    expect(changes).toEqual([
      [2, 2],
      [0, 0.96],
      [2, 2],
      [0, 0.96],
      [2, 2],
    ]);
  });

  it("keeps sparse edits independent of later changes to the map and skipped atoms", () => {
    const ids = [0, 1, 2];
    const value = new Map([
      [0, -0.8],
      [2, 0.4],
    ]);
    const charges = () =>
      [0, 1, 2].map((id) => scene.getAttribute("atom", id, "charge"));
    scene.setAttribute("atom", 2, "charge", 0);
    app.commandManager.execute(
      new SetAttributeCommand(app, { type: "atom", ids, key: "charge", value }),
    );
    expect(charges()).toEqual([-0.8, undefined, 0.4]);
    scene.setAttribute("atom", 1, "charge", 0.5);
    ids.pop();
    value.clear();
    value.set(1, 9);
    for (let i = 0; i < 2; i++) {
      app.commandManager.undo();
      expect(charges()).toEqual([undefined, 0.5, 0]);
      app.commandManager.redo();
      expect(charges()).toEqual([-0.8, 0.5, 0.4]);
    }
  });

  it("unwinds scalar and per-bond edits in order, including absent attributes", () => {
    const ids = [0, 1];
    const labels = () =>
      ids.map((id) => scene.getAttribute("bond", id, "label"));
    scene.setAttribute("bond", 1, "label", "original");
    for (const value of [
      new Map([
        [0, "a"],
        [1, "b"],
      ]),
      "both",
    ]) {
      app.commandManager.execute(
        new SetAttributeCommand(app, {
          type: "bond",
          ids,
          key: "label",
          value,
        }),
      );
    }
    for (let i = 0; i < 2; i++) {
      expect(labels()).toEqual(["both", "both"]);
      app.commandManager.undo();
      expect(labels()).toEqual(["a", "b"]);
      app.commandManager.undo();
      expect(labels()).toEqual([undefined, "original"]);
      app.commandManager.redo();
      expect(labels()).toEqual(["a", "b"]);
      app.commandManager.redo();
    }
  });

  it("restores bond metadata on a previously unedited frame row", () => {
    app.commandManager.execute(
      new SetAttributeCommand(app, {
        type: "bond",
        ids: [0],
        key: "bondType",
        value: 2,
      }),
    );
    expect(scene.metaRegistry.bonds.getMeta(0)?.bondType).toBe(2);
    app.commandManager.undo();
    expect(scene.metaRegistry.bonds.getMeta(0)?.bondType).toBe(1);
  });

  describe("frame attributes sharing names with scene metadata", () => {
    for (const type of ["atom", "bond"] as const) {
      for (const present of [true, false]) {
        it(`restores ${present ? "existing" : "absent"} ${type} type labels`, () => {
          const labels = type === "atom" ? ["O.3", "H", "H"] : ["OH1", "OH2"];
          if (present) frame.get(`${type}s`).set("type", labels);
          const ids = [0, 1];
          const source =
            type === "atom"
              ? scene.metaRegistry.atoms
              : scene.metaRegistry.bonds;
          const read = () =>
            ids.map((id) => scene.getAttribute(type, id, "type"));
          const original = present
            ? labels.slice(0, 2)
            : [undefined, undefined];
          expect(read()).toStrictEqual(original);
          const value = new Map([
            [0, "A"],
            [1, "B"],
          ]);
          app.commandManager.execute(
            new SetAttributeCommand(app, { type, ids, key: "type", value }),
          );
          for (let i = 0; i < 2; i++) {
            expect(read()).toStrictEqual(["A", "B"]);
            for (const id of ids) expect(source.getMeta(id)?.type).toBe(type);
            app.commandManager.undo();
            expect(read()).toStrictEqual(original);
            for (const id of ids) expect(source.getMeta(id)?.type).toBe(type);
            app.commandManager.redo();
          }
        });
      }
    }

    it("keeps frame labels separate from bond identity and order after an unrelated edit", () => {
      for (const key of ["bondId", "bondType", "bondNumber"]) {
        frame.get("bonds").set(key, ["OH1", "OH2"]);
        scene.setAttribute("bond", 0, "charge", 0);
        app.commandManager.execute(
          new SetAttributeCommand(app, {
            type: "bond",
            ids: [0],
            key,
            value: "A",
          }),
        );
        expect(scene.getAttribute("bond", 0, key)).toBe("A");
        app.commandManager.undo();
        expect(scene.getAttribute("bond", 0, key)).toBe("OH1");
        expect(scene.metaRegistry.bonds.getMeta(0)).toMatchObject({
          bondId: 0,
          bondType: 1,
          bondNumber: 1,
        });
      }
    });

    it("restores a missing element on a coordinates-only frame", () => {
      const atoms = new Block();
      for (const axis of ["x", "y", "z"]) atoms.set(axis, new Float64Array(3));
      frame.set("atoms", atoms);
      const read = () => scene.getAttribute("atom", 0, "element");
      expect(read()).toBeUndefined();
      app.commandManager.execute(
        new SetAttributeCommand(app, {
          type: "atom",
          ids: [0],
          key: "element",
          value: "C",
        }),
      );
      for (let i = 0; i < 2; i++) {
        expect(read()).toBe("C");
        expect(scene.metaRegistry.atoms.getMeta(0)?.element).toBe("C");
        app.commandManager.undo();
        expect(read()).toBeUndefined();
        expect(scene.metaRegistry.atoms.getMeta(0)?.element).toBe("");
        app.commandManager.redo();
      }
    });
  });

  it("rejects unknown and deleted IDs before creating any edits or history", () => {
    scene.metaRegistry.atoms.removeEdit(1);
    for (const type of ["atom", "bond"] as const) {
      for (const id of [99, -1, 0.5, type === "atom" ? 1 : 2]) {
        const args = { type, ids: [0, id], key: "label", value: "new" };
        expect(() =>
          app.commandManager.execute(new SetAttributeCommand(app, args)),
        ).toThrow();
        expect(scene.getAttribute(type, 0, "label")).toBeUndefined();
      }
    }
    expect(scene.hasUnsavedChanges).toBe(false);
    expect(app.commandManager.canUndo()).toBe(false);
  });

  it("leaves the first atom and history intact when another target disappears before undo", () => {
    const args = {
      type: "atom" as const,
      ids: [0, 1],
      key: "element",
      value: "C",
    };
    app.commandManager.execute(new SetAttributeCommand(app, args));
    scene.metaRegistry.atoms.removeEdit(1);
    expect(() => app.commandManager.undo()).toThrow(/atom id 1/);
    expect(scene.getAttribute("atom", 0, "element")).toBe("C");
    expect(app.commandManager.canUndo()).toBe(true);
    expect(app.commandManager.canRedo()).toBe(false);
  });

  it("checks every coordinate before writing the first atom", () => {
    for (const [key, invalid] of [
      ["x", Infinity],
      ["y", -Infinity],
      ["z", NaN],
    ] as const) {
      const value = new Map([
        [0, 2],
        [1, invalid],
      ]);
      expect(() =>
        app.commandManager.execute(
          new SetAttributeCommand(app, {
            type: "atom",
            ids: [0, 1],
            key,
            value,
          }),
        ),
      ).toThrow(/coordinate/);
      expect(scene.getAttribute("atom", 0, key)).toBe(0);
    }
    expect(scene.metaRegistry.atoms.edits.size).toBe(0);
    expect(scene.hasUnsavedChanges).toBe(false);
    expect(app.commandManager.canUndo()).toBe(false);
  });
});
