import { Vector3 } from "@babylonjs/core";
import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import type { MolvisApp } from "../../src/app";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { Measurements } from "../../src/measure/measurements";
import { MeasureMode } from "../../src/mode/measure";

// Replace browser input only. The mode, readings and anchors are the real ones.
rstest.mock("../../src/mode/base", () => ({
  ModeType: { Measure: "measure" },
  BaseMode: class {
    constructor(
      _name: string,
      readonly app: Fixture,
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

class PointerMeasureMode extends MeasureMode {
  click() {
    return this._on_left_up({} as never);
  }
  escape() {
    this._on_press_escape();
  }
}

/** Atoms on a planar zigzag, 1 Å apart; a row may move, vanish or swap. */
class Fixture {
  readonly events = new EventEmitter<MolvisEventMap>();
  rows = [
    { id: 10, at: new Vector3(1, 1, 1) },
    { id: 20, at: new Vector3(2, 1, 1) },
    { id: 30, at: new Vector3(2, 2, 1) },
    { id: 40, at: new Vector3(3, 2, 1) },
  ];
  readonly measurements = new Measurements(
    this.events,
    (row) => this.rows[row]?.at ?? null,
    () => this.rows.map((row) => row.id),
  );
  readonly preview = rstest.fn();
  readonly primary = { highlighter: { highlightPreview: this.preview } };
  readonly world = {
    sceneIndex: {
      getMeta: (_mesh: number, slot: number) => ({
        type: "atom",
        atomId: slot,
      }),
      getSelectionKeyForAtom: (row: number) => `1:${row}`,
    },
  };
  drawnBox = undefined;
  hit: object | null = null;
  syncHighlightFromActive() {}
  setMode = rstest.fn();
  readonly mode = new PointerMeasureMode(this as unknown as MolvisApp);

  async click(...rows: number[]) {
    for (const row of rows) {
      this.hit = {
        type: "atom",
        mesh: { uniqueId: 1 },
        thinInstanceIndex: row,
      };
      await this.mode.click();
    }
  }

  render(changeKind: "full" | "position" = "full") {
    this.measurements.refresh(undefined);
    this.events.emit("frame-rendered", { changeKind } as never);
  }

  values() {
    return this.measurements.readings().map((r) => r.value);
  }
}

describe("MeasureMode", () => {
  let fixture: Fixture;
  afterEach(() => fixture.mode.finish());

  it("measures each click against the atoms clicked before it", async () => {
    fixture = new Fixture();
    fixture.mode.start();
    await fixture.click(0, 1, 2, 2, 3);
    expect(fixture.values()).toEqual([
      "1.00 Å",
      "1.00 Å",
      "1.00 Å",
      "90.00°",
      "90.00°",
      expect.stringMatching(/^-?180\.00°$/),
    ]);
    fixture.hit = { type: "empty" };
    await fixture.mode.click();
    expect(fixture.values()).toEqual([]);
  });

  it("extends a chain from the same atoms after the rows were reordered", async () => {
    fixture = new Fixture();
    fixture.mode.start();
    await fixture.click(0, 1);
    fixture.rows.reverse();
    fixture.render();
    expect(fixture.preview).toHaveBeenLastCalledWith(["1:3", "1:2"]);
    await fixture.click(1);
    expect(fixture.measurements.items.at(-1)?.atoms).toEqual([3, 2, 1]);
    expect(fixture.values()).toEqual(["1.00 Å", "1.00 Å", "90.00°"]);
  });

  it("does not join a chain across an atom that left the canvas", async () => {
    fixture = new Fixture();
    fixture.mode.start();
    await fixture.click(0, 1, 2);
    fixture.rows = fixture.rows.filter((row) => row.id !== 20);
    fixture.render();
    expect(fixture.preview).toHaveBeenLastCalledWith(["1:1"]);
    await fixture.click(2);
    expect(fixture.values().filter((value) => value !== "—")).toEqual([
      "1.00 Å",
    ]);
  });

  it("drops the pending chain first, then the readings, then the mode", async () => {
    fixture = new Fixture();
    fixture.mode.start();
    await fixture.click(0, 1);
    fixture.mode.escape();
    expect(fixture.values()).toEqual(["1.00 Å"]);
    fixture.mode.escape();
    expect(fixture.values()).toEqual([]);
    fixture.mode.escape();
    expect(fixture.setMode).toHaveBeenCalledWith("select");
  });
});
