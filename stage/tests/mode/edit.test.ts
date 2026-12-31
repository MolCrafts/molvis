import {
  type AbstractMesh,
  type Mesh,
  type PointerInfo,
  Vector2,
  Vector3,
} from "@babylonjs/core";
import { Conformer, type Frame, SmilesIr } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it, rstest } from "@rstest/core";
import type { MolvisApp } from "../../src/app";
import type { Command } from "../../src/commands/base";
import { CommandManager } from "../../src/commands/manager";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { EditMode } from "../../src/mode/edit";
import type { SceneHit } from "../../src/mode/types";
import { SceneIndex } from "../../src/scene_index";
import { SelectionManager } from "../../src/selection_manager";
import "../setup_wasm";

rstest.mock("../../src/mode/base", () => {
  return {
    ModeType: { Edit: "edit" },
    BaseMode: class {
      _pointer_down_xy = new Vector2();
      _pointer_up_xy = new Vector2();
      constructor(
        _name: string,
        readonly app: EditFixture,
      ) {}
      get world() {
        return this.app.world;
      }
      get _is_dragging() {
        return (
          this._pointer_up_xy.subtract(this._pointer_down_xy).length() > 0.2
        );
      }
      get_pointer_xy() {
        return new Vector2(
          this.world.scene.pointerX,
          this.world.scene.pointerY,
        );
      }
      async _on_pointer_down() {
        this._pointer_down_xy = this.get_pointer_xy();
      }
      async _on_pointer_up() {
        this._pointer_up_xy = this.get_pointer_xy();
      }
      async _on_pointer_move() {}
      async pickHit() {
        return this.app.hit;
      }
      projectPointerOnScreenPlane() {
        return this.app.projected.clone();
      }
      isPointerOnWorkbenchChrome() {
        return false;
      }
      isPointerNearCanvasSideEdge() {
        return false;
      }
      start() {}
      finish() {}
    },
  };
});
rstest.mock("../../src/ui/menus/controller", () => ({
  ContextMenuController: class {},
}));
rstest.mock("../../src/mode/preview_impostor", () => ({
  PreviewManager: class {
    constructor(private readonly app: EditFixture) {}
    showAtom() {
      this.app.previews.push("atom");
    }
    showBond() {
      this.app.previews.push("bond");
    }
    hideAtom() {}
    hideBond() {}
    clear() {}
  },
}));

/** Only EditMode runs; camera, picker, preview renderer and artist are fakes. */
class EditFixture {
  readonly events = new EventEmitter<MolvisEventMap>();
  readonly canvas = {};
  readonly commands: Command<unknown>[] = [];
  readonly previews: string[] = [];
  readonly changes: Array<{
    kind: string;
    atomId?: number;
    atomId1?: number;
    atomId2?: number;
  }> = [];
  hit: SceneHit | null = null;
  projected = new Vector3(1.5, 0, 0);
  detached = 0;
  attached = 0;
  world = {
    scene: {
      pointerX: 100,
      pointerY: 100,
      getEngine: () => ({ getRenderingCanvas: () => this.canvas }),
    },
    camera: {
      detachControl: () => {
        this.detached++;
      },
      attachControl: () => {
        this.attached++;
      },
    },
    sceneIndex: {
      getNextAtomId: () => 42,
      getNextBondId: () => 5,
      getMeta: (meshId: number) => ({
        type: "atom",
        atomId: meshId === 8 ? 41 : 43,
        element: "C",
        position: { x: meshId === 8 ? 0 : 2, y: 0, z: 0 },
      }),
    },
  };
  artist = {
    drawAtom: async (_position: Vector3, options: { atomId: number }) => {
      this.changes.push({ kind: "atom", atomId: options.atomId });
      return { atomId: options.atomId, meshId: 1 };
    },
    drawBond: async (
      _start: Vector3,
      _end: Vector3,
      options: { atomId1: number; atomId2: number },
    ) => {
      this.changes.push({
        kind: "bond",
        atomId1: options.atomId1,
        atomId2: options.atomId2,
      });
      return { bondId: 5, meshId: 2 };
    },
    deleteAtom: () => {
      this.changes.pop();
    },
    deleteBond: () => {
      this.changes.pop();
    },
  };
  styleManager = { getAtomStyle: () => ({ color: "#555555" }) };
  commandManager = {
    execute: (command: Command<unknown>) => {
      this.commands.push(command);
    },
  };
  readonly mode = new EditMode(this as unknown as MolvisApp);
  pointer(x: number, y: number): PointerInfo {
    this.world.scene.pointerX = x;
    this.world.scene.pointerY = y;
    return {
      event: { target: this.canvas, button: 0, clientX: x, clientY: y },
    } as unknown as PointerInfo;
  }
  atom(meshId: number): SceneHit {
    return {
      type: "atom",
      mesh: { uniqueId: meshId } as AbstractMesh,
      thinInstanceIndex: 0,
      metadata: this.world.sceneIndex.getMeta(meshId),
    } as SceneHit;
  }
}

describe("EditMode pointer gestures", () => {
  it("Escape cancels an atom drag before release and restores camera control", async () => {
    const fixture = new EditFixture();
    fixture.hit = fixture.atom(8);
    await fixture.mode._on_pointer_down(fixture.pointer(100, 100));
    fixture.hit = null;
    await fixture.mode._on_pointer_move(fixture.pointer(160, 120));
    (
      fixture.mode as unknown as { _on_press_escape(): void }
    )._on_press_escape();
    await fixture.mode._on_pointer_up(fixture.pointer(160, 120));
    expect(fixture.commands).toEqual([]);
    expect(fixture.attached).toBe(1);
  });

  it("leaving Edit during an atom drag restores camera control", async () => {
    const fixture = new EditFixture();
    fixture.hit = fixture.atom(8);
    await fixture.mode._on_pointer_down(fixture.pointer(100, 100));
    fixture.mode.finish();
    expect(fixture.attached).toBe(1);
  });
  it("keeps the camera attached and draws nothing for an empty-space drag", async () => {
    const fixture = new EditFixture();
    await fixture.mode._on_pointer_down(fixture.pointer(100, 100));
    await fixture.mode._on_pointer_move(fixture.pointer(160, 120));
    await fixture.mode._on_pointer_up(fixture.pointer(160, 120));
    expect(fixture.detached).toBe(0);
    expect(fixture.previews).toEqual([]);
    expect(fixture.commands).toEqual([]);
  });

  it("does not place an atom when an orbit drag returns to its starting point", async () => {
    const fixture = new EditFixture();
    await fixture.mode._on_pointer_down(fixture.pointer(100, 100));
    await fixture.mode._on_pointer_move(fixture.pointer(160, 120));
    await fixture.mode._on_pointer_up(fixture.pointer(100, 100));
    expect(fixture.commands).toEqual([]);
  });

  it("still places a lone atom for an empty-space click", async () => {
    const fixture = new EditFixture();
    await fixture.mode._on_pointer_down(fixture.pointer(100, 100));
    await fixture.mode._on_pointer_up(fixture.pointer(100, 100));
    expect(fixture.commands).toHaveLength(1);
    await fixture.commands[0].do();
    expect(fixture.changes).toEqual([{ kind: "atom", atomId: 42 }]);
  });

  it("previews and creates one atom plus its bond as a single reversible edit", async () => {
    const fixture = new EditFixture();
    fixture.hit = fixture.atom(8);
    await fixture.mode._on_pointer_down(fixture.pointer(100, 100));
    expect(fixture.detached).toBe(1);
    fixture.hit = null;
    await fixture.mode._on_pointer_move(fixture.pointer(160, 120));
    expect(fixture.previews).toEqual(["atom", "bond"]);
    await fixture.mode._on_pointer_up(fixture.pointer(160, 120));
    expect(fixture.commands).toHaveLength(1);
    await fixture.commands[0].do();
    expect(fixture.changes).toEqual([
      { kind: "atom", atomId: 42 },
      { kind: "bond", atomId1: 41, atomId2: 42 },
    ]);
    await fixture.commands[0].undo();
    expect(fixture.changes).toEqual([]);
    expect(fixture.attached).toBe(1);
  });

  it("connects an existing target atom without creating an extra atom", async () => {
    const fixture = new EditFixture();
    fixture.hit = fixture.atom(8);
    await fixture.mode._on_pointer_down(fixture.pointer(100, 100));
    fixture.hit = fixture.atom(9);
    await fixture.mode._on_pointer_move(fixture.pointer(160, 120));
    await fixture.mode._on_pointer_up(fixture.pointer(160, 120));
    await fixture.commands[0].do();
    expect(fixture.changes).toEqual([
      { kind: "bond", atomId1: 41, atomId2: 43 },
    ]);
  });

  it("allows orbiting with a molecule stamp armed without placing a copy", async () => {
    const fixture = new EditFixture();
    fixture.mode.pendingMolecule = { free: () => {} } as Frame;
    await fixture.mode._on_pointer_down(fixture.pointer(100, 100));
    await fixture.mode._on_pointer_move(fixture.pointer(160, 120));
    await fixture.mode._on_pointer_up(fixture.pointer(160, 120));
    expect(fixture.detached).toBe(0);
    expect(fixture.commands).toEqual([]);
  });

  it("keeps the ethanol scene and history intact across failed bonded-atom drags, undo and redo", async () => {
    const fixture = new EditFixture();
    const history = new CommandManager(fixture as unknown as MolvisApp);
    fixture.commandManager = history;
    const events: unknown[] = [];
    fixture.events.on("history-change", (event) => events.push(event));

    const index = new SceneIndex();
    const selection = new SelectionManager(index);
    Object.assign(fixture.world, {
      sceneIndex: index,
      selectionManager: selection,
    });
    const ir = SmilesIr.parse("CCO");
    const graph = ir.toFrame();
    const conformer = new Conformer(false, 1);
    const frame = conformer.generate(graph);
    conformer.free();
    graph.free();
    ir.free();
    const mesh = { uniqueId: 8 } as Mesh;
    const bonds = { uniqueId: 9 } as Mesh;
    index.registerAtomFrame({
      frame,
      mesh,
      block: frame.get("atoms"),
      buffers: new Map(),
    });
    index.registerBondFrame({
      frame,
      mesh: bonds,
      block: frame.get("bonds"),
      buffers: new Map(),
    });
    index.promoteFrameToEditPool();
    selection.apply({ type: "replace", atoms: [0, 1], bonds: [0] });

    let failBond = false;
    let failDelete = false;
    Object.assign(fixture.artist, {
      async drawAtom(
        position: Vector3,
        { atomId, element }: { atomId: number; element: string },
      ) {
        index.createAtom({ atomId, element, position }, new Map());
        return { atomId, meshId: mesh.uniqueId };
      },
      async drawBond(
        start: Vector3,
        end: Vector3,
        options: {
          atomId1: number;
          atomId2: number;
          bondId: number;
          order: number;
        },
      ) {
        if (failBond) throw new Error("bond failed");
        const { atomId1, atomId2, bondId, order } = options;
        index.createBond(
          {
            atomId1,
            atomId2,
            bondId,
            bondType: order,
            bondNumber: order,
            start,
            end,
          },
          new Map(),
        );
        return { bondId, meshId: bonds.uniqueId };
      },
      deleteAtom(meshId: number, atomId: number) {
        if (failDelete) throw new Error("delete failed");
        index.unregisterEditAtom(meshId, atomId);
      },
      deleteBond: index.unregisterEditBond.bind(index),
    });

    const drag = async () => {
      fixture.hit = {
        type: "atom",
        mesh,
        thinInstanceIndex: 0,
        metadata: index.metaRegistry.atoms.getMeta(0)!,
      };
      await fixture.mode._on_pointer_down(fixture.pointer(100, 100));
      fixture.hit = null;
      await fixture.mode._on_pointer_move(fixture.pointer(160, 120));
      await fixture.mode._on_pointer_up(fixture.pointer(160, 120));
    };
    const snapshot = () => {
      const { atoms, bonds } = index.metaRegistry;
      return {
        atoms: Array.from(atoms.getAllIds(), (id) => atoms.getMeta(id)),
        bonds: Array.from(bonds.getAllIds(), (id) => bonds.getMeta(id)),
        counts: [index.topology.vcount(), index.topology.ecount()],
        neighbors: Array.from(atoms.getAllIds(), (id) =>
          index.topology.neighbors(id),
        ),
        selection: selection.getState(),
        dirty: index.hasUnsavedChanges,
      };
    };

    try {
      const original = snapshot();
      await drag();
      const edited = snapshot();
      expect(edited.counts).toEqual([4, 3]);
      expect(edited.dirty).toBe(true);
      expect(index.topology.endpoints(2)).toEqual([0, 3]);
      expect(edited.selection).toEqual(original.selection);

      failDelete = true;
      await expect(history.undo()).rejects.toThrow("delete failed");
      expect(snapshot()).toEqual(edited);
      expect(events).toHaveLength(1);

      failDelete = false;
      await fixture.mode._on_press_ctrl_z();
      expect(snapshot()).toEqual(original);
      failBond = true;
      await expect(drag()).rejects.toThrow("bond failed");
      expect(fixture.attached).toBe(2);
      expect(snapshot()).toEqual(original);
      expect(history.canUndo()).toBe(false);
      expect(history.canRedo()).toBe(true);
      await expect(history.redo()).rejects.toThrow("bond failed");
      expect(snapshot()).toEqual(original);
      expect(events).toHaveLength(2);

      failBond = false;
      await fixture.mode._on_press_ctrl_y();
      expect(snapshot()).toEqual(edited);
      failBond = true;
      await expect(drag()).rejects.toThrow("bond failed");
      expect(snapshot()).toEqual(edited);
      expect(events).toEqual([
        { canUndo: true, canRedo: false },
        { canUndo: false, canRedo: true },
        { canUndo: true, canRedo: false },
      ]);

      // A separate deletion of a frame bond leaves only a tombstone.
      index.unregisterEditBond(bonds.uniqueId, 1);
      await fixture.mode._on_press_ctrl_z();
      expect(index.topology.ecount()).toBe(1);
      expect(index.hasUnsavedChanges).toBe(true);
    } finally {
      index.clear();
      frame.free();
    }
  });
});
