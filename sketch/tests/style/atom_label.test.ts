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

  // Bonds in every direction a 30 degree layout uses, one to four at a time.
  const directions = Array.from({ length: 12 }, (_, k) => (k * Math.PI) / 6);
  const neighborsAt = (angles: readonly number[]) =>
    angles.map((a) => ({ x: 30 * Math.cos(a), y: 30 * Math.sin(a) }));
  /** From the ring's edge to the nearest bond, in px; negative when crossed. */
  const clearance = (
    atom: ConstructorParameters<typeof AtomLabel>[0],
    angles: readonly number[],
  ) => {
    const mark = new AtomLabel(
      atom,
      { x: 0, y: 0 },
      neighborsAt(angles),
    ).chargeMark(20);
    if (!mark) throw new Error("no charge mark");
    return Math.min(
      ...angles.map((a) => {
        const along = Math.max(
          0,
          mark.cx * Math.cos(a) + mark.cy * Math.sin(a),
        );
        return (
          Math.hypot(
            mark.cx - along * Math.cos(a),
            mark.cy - along * Math.sin(a),
          ) - mark.radius
        );
      }),
    );
  };

  it("keeps the ringed sign off the bonds", () => {
    for (const element of ["N", "Cl"])
      for (const charge of [1, -1, 2])
        for (const first of directions)
          for (const second of directions) {
            const third = first + (2 * Math.PI) / 3;
            const cross = [0, 1, 2, 3].map(
              (k) => first + Math.PI / 4 + (k * Math.PI) / 2,
            );
            for (const angles of [
              [first],
              [first, second],
              [first, third],
              cross,
            ])
              expect(
                clearance({ element, x: 0, y: 0, charge }, angles),
                `${element} ${charge} ${angles}`,
              ).toBeGreaterThan(0);
          }
  });

  it("never sets a magnitude as a subscript while an upper corner is free", () => {
    const magnitude = new AtomLabel(
      { element: "Ca", x: 0, y: 0, charge: 2 },
      { x: 0, y: 0 },
      neighborsAt([-Math.PI / 6]),
    )
      .runs(20)
      .find((run) => run.role === "charge");
    expect(magnitude?.dy).toBeLessThan(0);
  });

  it("leaves the sign at the upper right while no bond is there", () => {
    const at = (angles: number[]) =>
      new AtomLabel(
        { element: "N", x: 0, y: 0, charge: 1 },
        { x: 0, y: 0 },
        neighborsAt(angles),
      ).chargeMark(20);
    // N+ between two horizontal and two vertical bonds.
    expect(at([0, Math.PI / 2, Math.PI, -Math.PI / 2])).toEqual(at([]));
  });
});
