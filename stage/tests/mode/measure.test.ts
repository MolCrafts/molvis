import { Mesh, NullEngine, type PointerInfo, Scene } from "@babylonjs/core";
import type { TextBlock } from "@babylonjs/gui";
import { Box, Cell } from "@molcrafts/molvis-core/molrs";
import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import {
  buildAtomBuffers,
  refreshAtomPositions,
} from "../../src/artist/atom_buffer";
import { StyleManager } from "../../src/artist/style_manager";
import { CommandManager } from "../../src/commands/manager";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { viewAtomCoords } from "../../src/io/atom_coords";
import { loadTextTrajectory } from "../../src/io/reader";
import { MeasureMode } from "../../src/mode/measure";
import type { SceneHit } from "../../src/mode/types";
import { TextLabelOverlay } from "../../src/overlays/text_label";
import { SceneIndex } from "../../src/scene_index";
import { System } from "../../src/system";

// Replace browser input only. Keep the real scene, atom buffers and label controls.
rstest.mock("../../src/mode/base", () => ({
  ModeType: { Measure: "measure" },
  BaseMode: class {
    constructor(
      _name: string,
      readonly app: MeasureFixture,
    ) {}
    get world() {
      return this.app.world;
    }
    async pickHit() {
      return this.app.hit;
    }
    async _on_left_up() {}
    start() {}
    finish() {}
  },
}));
rstest.mock("../../src/ui/menus/controller", () => ({
  ContextMenuController: class {},
}));

const chain = `4
planar
C 1 1 1
C 2 1 1
C 2 2 1
C 3 2 1
4
twisted across the x boundary
C 9 1 1
C 1 1 1
C 2 2 1
C 2 2 2
`;

class PointerMeasureMode extends MeasureMode {
  click() {
    return this._on_left_up({} as PointerInfo);
  }
  escape() {
    this._on_press_escape();
  }
}

class MeasureFixture {
  readonly source = loadTextTrajectory(chain, "chain.xyz");
  readonly events = new EventEmitter<MolvisEventMap>();
  readonly system = new System(this.events);
  readonly scene = new Scene(new NullEngine());
  readonly mesh = new Mesh("atoms", this.scene);
  readonly index = new SceneIndex();
  readonly world = {
    scene: this.scene,
    sceneIndex: this.index,
    highlighter: { highlightPreview: rstest.fn() },
  };
  readonly labels = new Set<TextBlock>();
  readonly overlayManager = {
    labelTexture: {
      addControl: (control: TextBlock) => this.labels.add(control),
      removeControl: (control: TextBlock) => this.labels.delete(control),
    },
  };
  readonly mode = new PointerMeasureMode(this as unknown as MolvisApp);
  hit: SceneHit | null = null;
  syncHighlightFromActive() {}

  constructor() {
    this.system.trajectory = this.source.trajectory;
    const frame = this.system.frame;
    const block = frame.get("atoms");
    this.index.registerAtomFrame({
      mesh: this.mesh,
      frame,
      block,
      ...buildAtomBuffers(
        block,
        new StyleManager(this.scene),
        this.mesh.uniqueId,
      ),
    });
    this.mode.start();
  }

  async click(...ids: number[]) {
    for (const id of ids) {
      this.hit = {
        type: "atom",
        mesh: this.mesh,
        thinInstanceIndex: this.index.meshRegistry
          .getAtomState()!
          .getIndex(id)!,
        metadata: this.index.metaRegistry.atoms.getMeta(id)!,
      };
      await this.mode.click();
    }
  }

  async seek() {
    await this.system.seekFrame(1);
    const frame = this.system.frame;
    const coords = viewAtomCoords(frame.get("atoms"))!;
    refreshAtomPositions(
      coords.x,
      coords.y,
      coords.z,
      this.index.meshRegistry.getAtomState()!,
    );
    const box = new Box(
      Cell.lengths(new Float64Array([10, 10, 10])),
      new Float64Array(3),
      [true, false, false],
    );
    this.events.emit("frame-rendered", { frame, box, changeKind: "position" });
  }
}

let fixture: MeasureFixture;
afterEach(() => {
  rstest.restoreAllMocks();
  fixture.scene.getEngine().dispose();
  fixture.source.dispose();
});

describe("live measurements", () => {
  it("updates readings, dashed endpoints and canvas labels once after seeking an XYZ trajectory", async () => {
    fixture = new MeasureFixture();
    const { mode, scene, events, labels } = fixture;
    mode.distanceUnit = "nanometer";
    mode.angleUnit = "radians";
    mode.precision = 3;
    const create = rstest.spyOn(TextLabelOverlay, "create");
    await fixture.click(0, 1, 2, 3);
    const ids = mode.readings.map((row) => row.id);
    expect(mode.readings[0].value).toBe("0.100 nm");
    const line = scene.getMeshByName("measurement_line")!;
    const updates: string[][] = [];
    events.on("measurements-change", () =>
      updates.push(mode.readings.map((row) => row.value)),
    );
    await fixture.seek();
    expect(updates).toEqual([
      [
        "0.200 nm",
        "0.141 nm",
        "0.100 nm",
        "2.356 rad",
        "1.571 rad",
        "-1.571 rad",
      ],
    ]);
    expect(mode.readings.map((row) => row.id)).toEqual(ids);
    expect(Array.from(labels, (label) => label.text).sort()).toEqual([
      "0.100 nm",
      "0.141 nm",
      "0.200 nm",
    ]);
    const label = create.mock.results[0].value as TextLabelOverlay;
    expect(label.props.position).toEqual([10, 1, 1]);
    const project = rstest.spyOn(label, "updateScreenPositions");
    scene.onBeforeRenderObservable.notifyObservers(scene);
    expect(project.mock.calls[0][0]?.end.asArray()).toEqual([11, 1, 1]);
    const bounds = line.getHierarchyBoundingVectors();
    expect(bounds.min.x).toBeCloseTo(9);
    expect(bounds.max.x).toBeCloseTo(11);
    expect(updates).toHaveLength(1);
  });

  it("extends a partial chain from the displayed atom and the rendered cell", async () => {
    fixture = new MeasureFixture();
    await fixture.click(0);
    await fixture.seek();
    await fixture.click(1, 2);
    expect(fixture.mode.readings.map((row) => row.value)).toEqual([
      "2.00 Å",
      "1.41 Å",
      "135.00°",
    ]);
  });

  it("tracks direct edit-pool motion once and ignores camera-only renders", async () => {
    fixture = new MeasureFixture();
    const { mode, scene, events, labels, index } = fixture;
    index.promoteFrameToEditPool();
    await fixture.click(0, 1);
    const changes = rstest.fn();
    events.on("measurements-change", changes);
    index.meshRegistry.updateAtom(1, new Map([["instanceData", [1, 1, 3, 1]]]));
    scene.onBeforeRenderObservable.notifyObservers(scene);
    scene.onBeforeRenderObservable.notifyObservers(scene);
    expect(mode.readings[0].value).toBe("2.00 Å");
    expect(Array.from(labels, (label) => label.text)).toEqual(["2.00 Å"]);
    expect(changes).toHaveBeenCalledTimes(1);
  });

  it("follows undo, drops only deleted anchors across a slot shift and releases resources", async () => {
    fixture = new MeasureFixture();
    const { mode, scene, events, labels, index, mesh } = fixture;
    const history = new CommandManager(fixture as unknown as MolvisApp);
    index.promoteFrameToEditPool();
    await fixture.click(0, 1, 2, 3);
    mode.escape();
    const changes = rstest.fn();
    events.on("measurements-change", changes);
    const move = (x: number) =>
      index.meshRegistry.updateAtom(
        0,
        new Map([["instanceData", [x, 1, 1, 1]]]),
      );
    await history.execute({ do: () => move(-1), undo: () => move(1) });
    expect(mode.readings[0].value).toBe("3.00 Å");
    await history.undo();
    expect(mode.readings[0].value).toBe("1.00 Å");
    expect(changes).toHaveBeenCalledTimes(2);
    index.unregisterEditAtom(mesh.uniqueId, 1);
    events.emit("frame-rendered", {
      frame: fixture.system.frame,
      changeKind: "full",
    });
    expect(mode.readings).toEqual([
      {
        id: expect.any(String),
        type: "distance",
        atoms: [2, 3],
        value: "1.00 Å",
      },
    ]);
    expect(labels.size).toBe(1);
    expect(
      scene.meshes.filter((m) => m.name === "measurement_line"),
    ).toHaveLength(1);
    expect(changes).toHaveBeenCalledTimes(3);
    const off = rstest.spyOn(events, "off");
    mode.finish();
    expect(off.mock.calls.map(([name]) => name)).toEqual(
      expect.arrayContaining([
        "frame-change",
        "frame-rendered",
        "history-change",
      ]),
    );
    expect(scene.onBeforeRenderObservable.hasObservers()).toBe(false);
    expect(labels.size).toBe(0);
    expect(scene.meshes.map((m) => m.name)).toEqual([mesh.name]);
    expect(scene.getMaterialByName("measurement_line_mat")).toBeNull();
  });
});
