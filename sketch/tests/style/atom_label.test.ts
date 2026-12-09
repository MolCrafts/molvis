import { describe, expect, it } from "@rstest/core";
import { AtomLabel } from "../../src/style/atom_label";

describe("AtomLabel", () => {
  it("puts hydrogens on the side away from the bonds", () => {
    const right = new AtomLabel(
      { element: "O", x: 0, y: 0, hydrogens: 1 },
      { x: 0, y: 0 },
      [{ x: -10, y: 0 }],
    );
    const left = new AtomLabel(
      { element: "O", x: 0, y: 0, hydrogens: 1 },
      { x: 0, y: 0 },
      [{ x: 10, y: 0 }],
    );
    const hRight = right.runs(20).find((r) => r.text === "H");
    const hLeft = left.runs(20).find((r) => r.text === "H");
    expect(hRight?.dx).toBeGreaterThan(0);
    expect(hLeft?.dx).toBeLessThan(0);
  });

  it("points the free direction away from the neighbors", () => {
    const label = new AtomLabel({ element: "C", x: 0, y: 0 }, { x: 0, y: 0 }, [
      { x: 10, y: 0 },
    ]);
    expect(label.freeDirection.x).toBeCloseTo(-1, 6);
    const lone = new AtomLabel(
      { element: "C", x: 0, y: 0 },
      { x: 0, y: 0 },
      [],
    );
    expect(lone.freeDirection).toEqual({ x: 0, y: -1 });
  });

  it("rings a unit charge and draws its sign as strokes", () => {
    const mark = (charge: number) =>
      new AtomLabel({ element: "N", x: 0, y: 0, charge }, { x: 0, y: 0 }, []);
    const plus = mark(1).chargeMark(20);
    const minus = mark(-1).chargeMark(20);
    expect(plus?.strokes).toHaveLength(2);
    expect(minus?.strokes).toHaveLength(1);
    // Superscript position: right of the symbol and above the baseline.
    expect((plus?.cx ?? 0) - (plus?.radius ?? 0)).toBeGreaterThan(
      mark(1).extent(20).right,
    );
    expect(plus?.cy).toBeLessThan(0);
    // The sign stays inside its ring.
    for (const stroke of plus?.strokes ?? []) {
      for (const end of [stroke.from, stroke.to]) {
        expect(
          Math.hypot(end.x - (plus?.cx ?? 0), end.y - (plus?.cy ?? 0)),
        ).toBeLessThan(plus?.radius ?? 0);
      }
    }
    expect(
      mark(1)
        .runs(20)
        .map((run) => run.text),
    ).toEqual(["N"]);
    expect(mark(0).chargeMark(20)).toBeNull();
    expect(
      new AtomLabel(
        { element: "N", x: 0, y: 0 },
        { x: 0, y: 0 },
        [],
      ).chargeMark(20),
    ).toBeNull();
  });

  it("writes a multiple charge as its magnitude before the ringed sign", () => {
    const label = new AtomLabel(
      { element: "Ca", x: 0, y: 0, charge: 2 },
      { x: 0, y: 0 },
      [],
    );
    const magnitude = label.runs(20).find((run) => run.role === "charge");
    const mark = label.chargeMark(20);
    expect(magnitude?.text).toBe("2");
    expect((mark?.cx ?? 0) - (mark?.radius ?? 0)).toBeGreaterThan(
      magnitude?.dx ?? Infinity,
    );
    expect(mark?.strokes).toHaveLength(2);
  });
});
