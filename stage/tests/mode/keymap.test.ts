import { Observable, type Scene } from "@babylonjs/core";
import { isMac } from "@molcrafts/molvis-core/platform";
import { describe, expect, it, rstest } from "@rstest/core";
import type { MolvisApp } from "../../src/app";
import { StyleManager } from "../../src/artist/style_manager";
import { CommandManager } from "../../src/commands/manager";
import { SetMaterialCommand } from "../../src/commands/material";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { ModeType } from "../../src/mode/base";
import { EditMode } from "../../src/mode/edit";
import { KEY_TO_MODE } from "../../src/mode/index";
import { ManipulateMode } from "../../src/mode/manipulate";
import { MeasureMode } from "../../src/mode/measure";
import { SelectMode } from "../../src/mode/select";
import { ViewMode } from "../../src/mode/view";

describe("KEY_TO_MODE", () => {
  it("matches the documented mode table (4 = Manipulate, 5 = Measure)", () => {
    // Regression guard: keyboard `4`/`5` were previously swapped relative to
    // app.setMode and the docs. Lock the mapping down.
    expect(KEY_TO_MODE["1"]).toBe(ModeType.View);
    expect(KEY_TO_MODE["2"]).toBe(ModeType.Select);
    expect(KEY_TO_MODE["3"]).toBe(ModeType.Edit);
    expect(KEY_TO_MODE["4"]).toBe(ModeType.Manipulate);
    expect(KEY_TO_MODE["5"]).toBe(ModeType.Measure);
  });

  it("only maps the five digit keys", () => {
    expect(Object.keys(KEY_TO_MODE).sort()).toEqual(["1", "2", "3", "4", "5"]);
  });
});

/** Deliver a canvas keydown at the document listener, without a browser. */
class KeyboardFixture {
  readonly canvas = { ownerDocument: new EventTarget(), matches: () => true };
  readonly world = {
    scene: {
      onPointerObservable: new Observable(),
      getEngine: () => ({ getRenderingCanvas: () => this.canvas }),
    },
    renderOnce() {},
  };
  readonly primary = {};
  readonly events = new EventEmitter<MolvisEventMap>();
  readonly styleManager = new StyleManager(
    this.world.scene as unknown as Scene,
  );
  readonly app = this as unknown as MolvisApp;
  readonly commandManager = new CommandManager(this.app);

  keydown(
    key: string,
    shiftKey = false,
    target: object = this.canvas,
    primary = true,
    path?: object[],
  ) {
    const event = Object.assign(new Event("keydown", { cancelable: true }), {
      key,
      ctrlKey: primary && !isMac,
      metaKey: primary && isMac,
      shiftKey,
    });
    if (path) Object.assign(event, { composedPath: () => path });
    Object.defineProperty(event, "target", { value: target });
    this.canvas.ownerDocument.dispatchEvent(event);
    return event.defaultPrevented;
  }
}

describe("Stage history shortcuts", () => {
  for (const Mode of [
    ViewMode,
    SelectMode,
    EditMode,
    MeasureMode,
    ManipulateMode,
  ]) {
    it(`${Mode.name} undoes and redoes one atom material change per keydown`, () => {
      const fixture = new KeyboardFixture();
      const { app, commandManager, styleManager } = fixture;
      new Mode(app);
      const atom = () => styleManager.getMaterial("atom");
      commandManager.execute(
        new SetMaterialCommand(app, "atom", { preset: "glossy" }),
      );
      const glossy = atom();
      commandManager.execute(
        new SetMaterialCommand(app, "atom", { preset: "unlit" }),
      );
      const unlit = atom();
      const changed = rstest.fn();
      app.events.on("history-change", changed);

      expect(fixture.keydown("z")).toBe(true);
      expect(atom()).toEqual(glossy);
      expect(fixture.keydown("Z", true)).toBe(true);
      expect(atom()).toEqual(unlit);
      expect(fixture.keydown("Z")).toBe(true);
      expect(atom()).toEqual(glossy);
      expect(fixture.keydown("z", true)).toBe(true);
      expect(atom()).toEqual(unlit);
      for (const key of ["y", "Y"]) {
        fixture.keydown("z");
        expect(fixture.keydown(key)).toBe(true);
        expect(atom()).toEqual(unlit);
      }
      expect(changed).toHaveBeenCalledTimes(8);
    });
  }

  it("leaves editing shortcuts and plain Shift+Z alone even while hovering the canvas", () => {
    const fixture = new KeyboardFixture();
    new EditMode(fixture.app);
    const undo = rstest.spyOn(fixture.commandManager, "undo");
    const redo = rstest.spyOn(fixture.commandManager, "redo");
    for (const target of [
      { tagName: "INPUT" },
      { tagName: "TEXTAREA" },
      { tagName: "DIV", isContentEditable: true },
    ]) {
      expect(fixture.keydown("z", false, target)).toBe(false);
      expect(fixture.keydown("Z", true, target)).toBe(false);
      expect(fixture.keydown("y", false, target)).toBe(false);
    }
    expect(fixture.keydown("Z", true, fixture.canvas, false)).toBe(false);
    expect(undo).not.toHaveBeenCalled();
    expect(redo).not.toHaveBeenCalled();
  });

  it("routes history to a focused canvas in a shadow root without hover", () => {
    const fixture = new KeyboardFixture();
    const { canvas, commandManager } = fixture;
    const root = { activeElement: canvas as object };
    const host = { shadowRoot: root };
    // Notebook keydowns reach the document retargeted to the mount host.
    Object.assign(canvas.ownerDocument, { activeElement: host });
    let hovered = false;
    Object.assign(canvas, {
      getRootNode: () => root,
      matches: (selector: string) =>
        (selector.includes(":hover") && hovered) ||
        (selector.includes(":focus") && root.activeElement === canvas),
    });
    new ViewMode(fixture.app);
    const undo = rstest.fn();
    const redo = rstest.fn();
    commandManager.execute({ do: redo, undo });
    redo.mockClear();

    const shortcuts = (origin: object) => {
      root.activeElement = origin;
      const path = [origin, root, host, canvas.ownerDocument];
      return [
        fixture.keydown("z", false, host, true, path),
        fixture.keydown("Z", true, host, true, path),
        fixture.keydown("Z", false, host, true, path),
        fixture.keydown("Y", false, host, true, path),
      ];
    };

    const ignored = [false, false, false, false];
    expect(shortcuts({ tagName: "BUTTON" })).toEqual(ignored);
    hovered = true;
    for (const field of [
      { tagName: "INPUT" },
      { tagName: "TEXTAREA" },
      { tagName: "DIV", isContentEditable: true },
    ]) {
      expect(shortcuts(field)).toEqual(ignored);
    }
    expect(undo).not.toHaveBeenCalled();
    expect(redo).not.toHaveBeenCalled();

    hovered = false;
    expect(shortcuts(canvas)).toEqual([true, true, true, true]);
    expect(undo).toHaveBeenCalledTimes(2);
    expect(redo).toHaveBeenCalledTimes(2);
  });

  it("leaves empty history unchanged without reporting an error", () => {
    const fixture = new KeyboardFixture();
    new ViewMode(fixture.app);
    const notify = rstest.fn();
    fixture.events.on("history-change", notify);
    fixture.events.on("status-message", notify);
    fixture.keydown("z");
    fixture.keydown("Z", true);
    fixture.keydown("y");
    expect(notify).not.toHaveBeenCalled();
  });

  it("reports a rejected Edit undo and keeps the command available", async () => {
    const fixture = new KeyboardFixture();
    new EditMode(fixture.app);
    fixture.commandManager.execute({
      do() {},
      async undo() {
        throw new Error("Cannot restore atom");
      },
    });
    const status = new Promise<MolvisEventMap["status-message"]>((resolve) => {
      fixture.events.on("status-message", resolve);
    });
    fixture.keydown("z");
    expect(await status).toEqual({
      type: "error",
      text: "Undo failed",
      detail: "Cannot restore atom",
    });
    expect(fixture.commandManager.canUndo()).toBe(true);
  });
});
