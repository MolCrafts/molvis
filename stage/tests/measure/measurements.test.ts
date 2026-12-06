import { Vector3 } from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { Measurements } from "../../src/measure/measurements";

/** Atoms on a square in the xy plane, 1.5 Å apart, movable by the test. */
function square() {
  const positions = new Map<number, Vector3>([
    [0, new Vector3(0, 0, 0)],
    [1, new Vector3(1.5, 0, 0)],
    [2, new Vector3(1.5, 1.5, 0)],
    [3, new Vector3(0, 1.5, 0)],
  ]);
  const events = new EventEmitter<MolvisEventMap>();
  let changes = 0;
  events.on("measurements-change", () => {
    changes++;
  });
  const model = new Measurements(events, (id) => positions.get(id) ?? null);
  return { model, positions, changes: () => changes };
}

describe("Measurements", () => {
  it("measures distances, angles and dihedrals from the atoms' positions", () => {
    const { model, changes } = square();
    const d = model.add("distance", [0, 1], undefined);
    const a = model.add("angle", [0, 1, 2], undefined);
    const t = model.add("dihedral", [0, 1, 2, 3], undefined);
    expect(d.value).toBeCloseTo(1.5);
    expect(d.segment?.to.x).toBeCloseTo(1.5);
    expect(a.value).toBeCloseTo(Math.PI / 2);
    expect(Math.abs(t.value ?? 1)).toBeCloseTo(0);
    expect(changes()).toBe(3);
    expect(model.readings().map((r) => r.value)).toEqual([
      "1.50 Å",
      "90.00°",
      "0.00°",
    ]);
  });

  it("follows the atoms when the frame changes", () => {
    const { model, positions } = square();
    const d = model.add("distance", [0, 1], undefined);
    positions.set(1, new Vector3(3, 0, 0));
    model.refresh(undefined);
    expect(model.items.find((r) => r.id === d.id)?.value).toBeCloseTo(3);
  });

  it("formats in the chosen unit and precision", () => {
    const { model } = square();
    model.add("distance", [0, 1], undefined);
    model.setFormat({ distanceUnit: "nanometer", precision: 3 });
    expect(model.readings()[0].value).toBe("0.150 nm");
    expect(() => model.setFormat({ precision: 0 })).toThrow(/precision/);
    expect(() =>
      model.setFormat({ distanceUnit: "furlong" as "angstrom" }),
    ).toThrow(/distanceUnit/);
  });

  it("refuses an atom list of the wrong length", () => {
    const { model } = square();
    expect(() => model.add("angle", [0, 1], undefined)).toThrow(/3 atoms/);
    expect(() => model.add("distance", [0, -1], undefined)).toThrow(
      /non-negative integer/,
    );
  });

  it("round-trips through its saved form", () => {
    const { model } = square();
    model.add("distance", [0, 1], undefined);
    model.add("angle", [0, 1, 2], undefined);
    model.setFormat({ angleUnit: "radians" });
    const saved = JSON.parse(JSON.stringify(model.toSaved()));

    const other = square().model;
    other.add("distance", [2, 3], undefined);
    other.restore(Measurements.check(saved, "measurements"), undefined);
    expect(other.toSaved()).toEqual(saved);
    expect(other.readings()[1].value).toBe("1.57 rad");
  });

  it("checks a saved form before anything is replaced", () => {
    expect(() =>
      Measurements.check(
        {
          format: {
            distanceUnit: "angstrom",
            angleUnit: "degrees",
            precision: 2,
          },
          items: [{ kind: "torsion", atoms: [0, 1] }],
        },
        "measurements",
      ),
    ).toThrow(/measurements\.items\[0\]\.kind/);
  });

  it("leaves a measurement of a missing atom without a value", () => {
    const { model, positions } = square();
    model.add("distance", [0, 1], undefined);
    positions.delete(1);
    model.refresh(undefined);
    expect(model.items[0].value).toBeNull();
    expect(model.readings()[0].value).toBe("—");
  });
});
