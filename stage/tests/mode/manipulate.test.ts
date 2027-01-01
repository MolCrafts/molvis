import "../setup_wasm";
import { readFileSync } from "node:fs";
import {
  ArcRotateCamera,
  type DragEvent,
  type DragStartEndEvent,
  Mesh,
  NullEngine,
  type PointerInfo,
  Quaternion,
  Scene,
  Vector3,
} from "@babylonjs/core";
import { Box, Cell } from "@molcrafts/molvis-core/molrs";
import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import type { MolvisApp } from "../../src/app";
import { computeBondMIDisplacements } from "../../src/artist";
import { buildAtomBuffers } from "../../src/artist/atom_buffer";
import { buildBondBuffers } from "../../src/artist/bond_buffer";
import { TUBE } from "../../src/artist/representation";
import { StyleManager } from "../../src/artist/style_manager";
import { CommandManager } from "../../src/commands/manager";
import { applyWrapIfEnabled } from "../../src/coords";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import type { TransformGizmo } from "../../src/gizmo/transform_gizmo";
import { readFrames } from "../../src/io/reader";
import { ManipulateMode } from "../../src/mode/manipulate";
import { SceneIndex } from "../../src/scene_index";
import { SelectionManager } from "../../src/selection_manager";

// Substitute pointer input and DOM bindings only. Use the real gizmo
// observables, scene buffers, selection and history on Babylon's NullEngine.
rstest.mock("../../src/mode/base", () => ({
  ModeType: { Manipulate: "manipulate" },
  BaseMode: class {
    constructor(
      _name: string,
      readonly app: Fixture,
    ) {}
    get world() {
      return this.app.world;
    }
    get scene() {
      return this.world.scene;
    }
    start() {}
    finish() {}
    async _on_pointer_down() {}
    async _on_pointer_up() {}
    async _on_pointer_move() {}
    async pickHit() {
      if (this.app.pickReady) await this.app.pickReady;
      if (this.app.emptyPick) return { type: "empty" };
      return { type: "atom", mesh: this.app.mesh, thinInstanceIndex: 0 };
    }
    projectPointerOnScreenPlane() {
      return this.app.pointer;
    }
  },
}));
rstest.mock("../../src/ui/menus/controller", () => ({
  ContextMenuController: class {},
}));

const aspirin = readFileSync(
  new URL("../../../docs/assets/aspirin.sdf", import.meta.url),
  "utf8",
);
const left = { event: { button: 0 } } as PointerInfo;
const dragEvent = {} as DragStartEndEvent;

class Fixture {
  readonly engine = new NullEngine();
  readonly scene = new Scene(this.engine);
  readonly mesh = new Mesh("atoms", this.scene);
  readonly index = new SceneIndex();
  readonly selection = new SelectionManager(this.index);
  readonly world = {
    scene: this.scene,
    sceneIndex: this.index,
    camera: new ArcRotateCamera("camera", 0, 1, 10, Vector3.Zero(), this.scene),
  };
  readonly primary = {
    sceneIndex: this.index,
    selection: this.selection,
    highlighter: { invalidateAndRebuild: rstest.fn() },
  };
  readonly events = new EventEmitter<MolvisEventMap>();
  readonly history = rstest.fn();
  readonly setMode = rstest.fn();
  readonly syncHighlightFromActive = rstest.fn();
  readonly styleManager = new StyleManager(this.scene);
  readonly artist = { applySceneIndexToMeshes: rstest.fn() };
  readonly commandManager = new CommandManager(this as unknown as MolvisApp);
  readonly mode = new ManipulateMode(this as unknown as MolvisApp);
  // Inputs normally dispatched by BaseMode and Babylon's utility layer.
  readonly controls = this.mode as unknown as {
    gizmo: TransformGizmo;
    _on_press_escape(): void;
  };
  readonly frame = readFrames(aspirin, "aspirin.sdf")[0];
  pointer = new Vector3(2, 3, 4);
  pickReady?: Promise<void>;
  emptyPick = false;

  constructor(layout: "standard" | "tube" | "wrapped" = "standard") {
    if (layout === "tube") this.styleManager.setRepresentation(TUBE);
    if (layout === "wrapped") {
      const source = this.frame;
      source.box = new Box(
        Cell.lengths(new Float64Array([12, 12, 12])),
        new Float64Array(3),
        [true, true, true],
      );
      this.frame = applyWrapIfEnabled(source, true);
      if (this.frame !== source) source.free();
    }
    const atoms = this.frame.get("atoms");
    const bonds = this.frame.get("bonds");
    const built = buildAtomBuffers(atoms, this.styleManager);
    this.index.registerAtomFrame({
      frame: this.frame,
      block: atoms,
      mesh: this.mesh,
      ...built,
    });
    const mesh = new Mesh("bonds", this.scene);
    this.index.registerBondFrame({
      frame: this.frame,
      block: bonds,
      mesh,
      ...buildBondBuffers(bonds, atoms, built.buffers.get("instanceColor")!, {
        radius: this.styleManager.getBondStyle(1).radius,
        orderMode: this.styleManager.getRepresentation().bondOrderMode,
        miDisplacements: computeBondMIDisplacements(this.frame, atoms, bonds),
      })!,
    });
    this.events.on("history-change", this.history);
    this.selection.apply({ type: "replace", atoms: [0, 4] });
    this.mode.start();
  }

  snapshot() {
    const { metaRegistry, meshRegistry } = this.index;
    const atoms = meshRegistry.getAtomState()!;
    const bonds = meshRegistry.getBondState()!;
    return {
      positions: [...metaRegistry.atoms.getAllIds()].map((id) => ({
        ...metaRegistry.atoms.getMeta(id)!.position,
      })),
      endpoints: [...metaRegistry.bonds.getAllIds()].map((id) =>
        metaRegistry.bonds.getMeta(id),
      ),
      xyz: atoms.buffers.get("instanceData")!.data.slice(),
      centers: bonds.buffers.get("instanceData0")!.data.slice(),
      directions: bonds.buffers.get("instanceData1")!.data.slice(),
    };
  }
}

describe("Manipulate history on aspirin.sdf", () => {
  let app: Fixture;
  afterEach(() => {
    app.mode.finish();
    app.scene.dispose();
    app.engine.dispose();
    app.frame.free();
  });

  it("records a free drag once and replays the original atoms and incident bonds after reselection", async () => {
    app = new Fixture();
    const { mode, commandManager } = app;
    const before = app.snapshot();
    await mode._on_pointer_down(left);
    await mode._on_pointer_move(left);
    app.pointer.set(5, 6, 7);
    await mode._on_pointer_move(left);
    expect(commandManager.canUndo()).toBe(false);
    await mode._on_pointer_up(left);
    expect(app.history).toHaveBeenCalledTimes(1);
    const after = app.snapshot();
    expect(after.positions[0]).toEqual({ x: 5, y: 6, z: 7 });
    expect(after.positions[4]).not.toEqual(before.positions[4]);
    for (const [id, position] of before.positions.entries()) {
      if (id !== 0 && id !== 4) expect(after.positions[id]).toEqual(position);
    }
    expect(after.endpoints[0]).toMatchObject({
      start: after.positions[0],
      end: after.positions[4],
    });
    expect(after.endpoints[1]).toMatchObject({
      start: after.positions[0],
      end: before.positions[11],
    });
    expect(after.centers).not.toEqual(before.centers);
    app.selection.apply({ type: "replace", atoms: [11] });
    for (let i = 0; i < 2; i++) {
      expect(await commandManager.undo()).toBe(true);
      expect(commandManager.canUndo()).toBe(false);
      expect(app.snapshot()).toEqual(before);
      expect(await commandManager.redo()).toBe(true);
      expect(app.snapshot()).toEqual(after);
      expect(mode.getCentroid()).toEqual(before.positions[11]);
    }
    expect(app.artist.applySceneIndexToMeshes).toHaveBeenCalledTimes(6);
    expect(app.primary.highlighter.invalidateAndRebuild).toHaveBeenCalledTimes(
      6,
    );
  });

  it.each(["move", "rotate"] as const)(
    "records one %s gizmo drag of a selected bond",
    async (tool) => {
      app = new Fixture();
      const { mode, commandManager } = app;
      app.selection.apply({ type: "replace", bonds: [0] });
      mode.setTool(tool);
      const gizmo = app.controls.gizmo;
      const handle =
        tool === "move" ? gizmo.positionGizmo : gizmo.rotationGizmo;
      const before = app.snapshot();
      const pivot = mode.getCentroid()!;
      handle.onDragStartObservable.notifyObservers(dragEvent);
      for (const amount of [1, 2]) {
        gizmo.setPose(
          { ...pivot, x: pivot.x + amount },
          Quaternion.FromEulerAngles(0, 0, amount),
        );
        handle.onDragObservable.notifyObservers({} as DragEvent);
      }
      expect(app.history).not.toHaveBeenCalled();
      handle.onDragEndObservable.notifyObservers(dragEvent);
      expect(app.history).toHaveBeenCalledTimes(1);
      const after = app.snapshot();
      expect(after.positions[0]).not.toEqual(before.positions[0]);
      expect(after.positions[4]).not.toEqual(before.positions[4]);
      expect(after.positions[11]).toEqual(before.positions[11]);
      await commandManager.undo();
      expect(app.snapshot()).toEqual(before);
      expect(gizmo.pivotPosition).toEqual(pivot);
      await commandManager.redo();
      expect(app.snapshot()).toEqual(after);
      expect(gizmo.pivotPosition.x).toBeCloseTo(
        pivot.x + (tool === "move" ? 2 : 0),
      );
    },
  );

  it.each(["before", "after"])(
    "ignores hover between clicks when the atom pick resolves %s release",
    async (timing) => {
      app = new Fixture();
      const before = app.snapshot();
      let resolvePick!: () => void;
      app.pickReady = new Promise<void>((resolve) => {
        resolvePick = resolve;
      });
      const down = app.mode._on_pointer_down(left);
      if (timing === "after") await app.mode._on_pointer_up(left);
      resolvePick();
      await down;
      if (timing === "before") await app.mode._on_pointer_up(left);
      // Move with the button up, then click empty space.
      app.emptyPick = true;
      await app.mode._on_pointer_move({
        event: { button: -1, buttons: 0 },
      } as PointerInfo);
      await app.mode._on_pointer_down(left);
      await app.mode._on_pointer_up(left);
      expect(app.history).not.toHaveBeenCalled();
      expect(app.snapshot()).toEqual(before);
    },
  );

  it.each([0, 0.125])(
    "records a move handle gesture only for actual displacement (delta %s)",
    async (dx) => {
      app = new Fixture();
      app.mode.setTool("move");
      const before = app.snapshot();
      // Exercise Babylon's actual axis transform, including the world matrix
      // round trip, before the aggregate gizmo drag observable runs.
      const axis = app.controls.gizmo.positionGizmo.xGizmo.dragBehavior;
      axis.onDragStartObservable.notifyObservers(dragEvent);
      axis.onDragObservable.notifyObservers({
        delta: new Vector3(dx, 0, 0),
        dragDistance: dx,
      } as DragEvent);
      axis.onDragEndObservable.notifyObservers(dragEvent);
      expect(app.history).toHaveBeenCalledTimes(dx === 0 ? 0 : 1);
      if (dx !== 0) {
        expect(app.snapshot().positions[0].x).toBeCloseTo(
          before.positions[0].x + dx,
        );
        expect(await app.commandManager.undo()).toBe(true);
      }
      expect(app.snapshot()).toEqual(before);
    },
  );

  it.each(["standard", "tube", "wrapped"] as const)(
    "restores the drawn bond geometry after undo in the %s layout",
    async (layout) => {
      app = new Fixture(layout);
      const { mode, commandManager } = app;
      // Atom 4 ends double bond 7 (one stick in Tube), and wrapping puts
      // atoms 0 and 4 on opposite sides of the cell for bond 0.
      const before = app.snapshot();
      await mode._on_pointer_down(left);
      await mode._on_pointer_move(left);
      await mode._on_pointer_up(left);
      const moved = app.snapshot();
      expect(moved.positions[4]).not.toEqual(before.positions[4]);
      expect(await commandManager.undo()).toBe(true);
      expect(app.snapshot()).toEqual(before);
      expect(await commandManager.redo()).toBe(true);
      expect(app.snapshot()).toEqual(moved);
    },
  );

  it("undoes successive absolute Euler edits one at a time and retains their rest pose", async () => {
    app = new Fixture();
    const { mode, commandManager } = app;
    const before = app.snapshot();
    mode.setEulerDegrees(0, 0, 30);
    const first = app.snapshot();
    mode.setEulerDegrees(0, 0, 70);
    const second = app.snapshot();
    expect(first.positions[0]).not.toEqual(second.positions[0]);
    expect(app.history).toHaveBeenCalledTimes(2);
    await commandManager.undo();
    expect(app.snapshot()).toEqual(first);
    expect(mode.getEulerDegrees().z).toBeCloseTo(30);
    await commandManager.undo();
    expect(app.snapshot()).toEqual(before);
    await commandManager.redo();
    expect(app.snapshot()).toEqual(first);
    await commandManager.redo();
    expect(app.snapshot()).toEqual(second);
    mode.setEulerDegrees(0, 0, 30);
    expect(app.snapshot()).toEqual(first);
  });

  it("restores an Euler change even when the only atom sits on the pivot", async () => {
    app = new Fixture();
    const { mode, commandManager } = app;
    app.selection.apply({ type: "replace", atoms: [0] });
    const before = app.snapshot();
    mode.setEulerDegrees(0, 0, 45);
    expect(app.history).toHaveBeenCalledTimes(1);
    expect(app.snapshot()).toEqual(before);
    await commandManager.undo();
    expect(mode.getEulerDegrees().z).toBeCloseTo(0);
    await commandManager.redo();
    expect(mode.getEulerDegrees().z).toBeCloseTo(45);
    expect(app.snapshot()).toEqual(before);
  });

  it("leaves the previous edit in place when undoing a drag, and keeps redo through a click", async () => {
    app = new Fixture();
    const { mode } = app;
    mode.setEulerDegrees(0, 0, 15);
    const rotated = app.snapshot();
    await mode._on_pointer_down(left);
    await mode._on_pointer_move(left);
    await mode._on_pointer_up(left);
    const moved = app.snapshot();
    expect(moved.positions[0]).not.toEqual(rotated.positions[0]);
    await app.commandManager.undo();
    expect(app.snapshot()).toEqual(rotated);
    expect(mode.getEulerDegrees().z).toBeCloseTo(15);
    await mode._on_pointer_down(left);
    await mode._on_pointer_up(left);
    await app.commandManager.redo();
    expect(app.snapshot()).toEqual(moved);
    expect(mode.getEulerDegrees().z).toBeCloseTo(0);
  });

  it.each([
    ["undo", "free"],
    ["redo", "free"],
    ["undo", "gizmo"],
    ["redo", "gizmo"],
  ] as const)(
    "keeps the result of %s when Escape cancels a pending drag (%s)",
    async (action, tool) => {
      app = new Fixture();
      const { mode, commandManager } = app;
      const original = app.snapshot();
      mode.setEulerDegrees(0, 0, 30);
      const rotated = app.snapshot();
      if (action === "redo") await commandManager.undo();
      const gizmo = app.controls.gizmo;
      const ring = gizmo.rotationGizmo;
      if (tool === "free") {
        await mode._on_pointer_down(left);
        await mode._on_pointer_move(left);
      } else {
        ring.onDragStartObservable.notifyObservers(dragEvent);
        gizmo.setPose(mode.getCentroid()!, Quaternion.FromEulerAngles(0, 0, 1));
        ring.onDragObservable.notifyObservers({} as DragEvent);
      }
      expect(await commandManager[action]()).toBe(true);
      const replayed = action === "undo" ? original : rotated;
      expect(app.snapshot()).toEqual(replayed);
      app.controls._on_press_escape();
      if (tool === "free") await mode._on_pointer_up(left);
      else ring.onDragEndObservable.notifyObservers(dragEvent);
      expect(commandManager.canUndo()).toBe(action === "redo");
      expect(commandManager.canRedo()).toBe(action === "undo");
      expect(app.snapshot()).toEqual(replayed);
    },
  );

  it("ignores clicks, empty selections and cancelled free and gizmo drags, even on late release", async () => {
    app = new Fixture();
    const { mode } = app;
    const before = app.snapshot();
    await mode._on_pointer_down(left);
    await mode._on_pointer_up(left);
    await mode._on_pointer_down(left);
    await mode._on_pointer_move(left);
    app.controls._on_press_escape();
    await mode._on_pointer_up(left);
    expect(app.snapshot()).toEqual(before);
    const gizmo = app.controls.gizmo.rotationGizmo;
    gizmo.onDragStartObservable.notifyObservers(dragEvent);
    gizmo.onDragEndObservable.notifyObservers(dragEvent);
    gizmo.onDragStartObservable.notifyObservers(dragEvent);
    gizmo.onDragObservable.notifyObservers({} as DragEvent);
    gizmo.onDragEndObservable.notifyObservers(dragEvent);
    gizmo.onDragStartObservable.notifyObservers(dragEvent);
    app.controls.gizmo.setPose(
      mode.getCentroid()!,
      Quaternion.FromEulerAngles(0, 0, 1),
    );
    gizmo.onDragObservable.notifyObservers({} as DragEvent);
    app.controls._on_press_escape();
    gizmo.onDragEndObservable.notifyObservers(dragEvent);
    app.selection.apply({ type: "clear" });
    mode.setEulerDegrees(0, 0, 45);
    expect(app.history).not.toHaveBeenCalled();
    expect(app.snapshot()).toEqual(before);
  });
});
