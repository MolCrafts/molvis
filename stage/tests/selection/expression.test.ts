import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import { ExpressionSelector } from "../../src/selection/expression";

describe("ExpressionSelector.selectFromFrame", () => {
  test("reads scalar columns without coordinates or species", () => {
    const atoms = new Block();
    atoms.set("charge", Float64Array.of(0.8, 0.2, 0.9));
    atoms.set("type", ["1", "2", "2"]);
    atoms.set("mol_id", BigUint64Array.of(5n, 6n, 7n));
    atoms.set("spin", BigInt64Array.of(-2n, 1n, -2n));
    atoms.set("occupied", [false, true, true]);
    atoms.set("class", Uint32Array.of(7, 7, 8));
    atoms.set("stress xx", Int16Array.of(-1, 0, 1));
    const frame = new Frame();
    frame.set("atoms", atoms);

    expect(
      ExpressionSelector.selectFromFrame(frame, "charge > 0.5 && type === '2'"),
    ).toEqual([2]);
    expect(
      ExpressionSelector.selectFromFrame(
        frame,
        "mol_id === 7 && spin === -2 && occupied === true",
      ),
    ).toEqual([2]);
    expect(
      ExpressionSelector.selectFromFrame(
        frame,
        'atom["stress xx"] < 1 && atom["class"] === 7',
      ),
    ).toEqual([0, 1]);
  });

  test("preserves row aliases and lets atom access colliding column names", () => {
    const atoms = new Block();
    atoms.set("id", BigUint64Array.of(101n, 42n));
    atoms.set("index", Int32Array.of(5, 6));
    atoms.set("xu", Float64Array.of(-2, 4));
    atoms.set("yu", Float64Array.of(0, 0));
    atoms.set("zu", Float64Array.of(0, 0));
    const frame = new Frame();
    frame.set("atoms", atoms);

    expect(
      ExpressionSelector.selectFromFrame(
        frame,
        "Math.abs(x) > 3 && atom.x === xu",
      ),
    ).toEqual([1]);
    expect(
      ExpressionSelector.selectFromFrame(
        frame,
        'id === 1 && index === 1 && atom.atomId === 1 && atom["id"] === 42 && atom.index === 6',
      ),
    ).toEqual([1]);
  });

  test("keeps canonical species and raw labels distinct across evaluator calls", () => {
    const atoms = new Block();
    atoms.set("atomic_number", BigUint64Array.of(6n, 8n));
    atoms.set("element", ["CA", "OH"]);
    atoms.set("atomId", Int32Array.of(31, 42));
    atoms.set("id", BigUint64Array.of(9007199254740992n, 9007199254740993n));
    const frame = new Frame();
    frame.set("atoms", atoms);

    expect(
      ExpressionSelector.selectFromFrame(
        frame,
        'element === "O" && atom.element === "O" && columns["element"] === "OH" && atom.id === 9007199254740993n',
      ),
    ).toEqual([1]);
    expect(
      ExpressionSelector.selectFromFrame(
        frame,
        'atom.atomId === 1 && columns["atomId"] === 42',
      ),
    ).toEqual([1]);
    const expression = 'element === "C" && index === 0';
    expect(ExpressionSelector.selectFromFrame(frame, expression)).toEqual([0]);
    const evaluate = ExpressionSelector.compile(expression);
    expect(evaluate({}, 1, 2, 3, "C", 42, 0)).toBe(true);
    expect(ExpressionSelector.selectFromFrame(frame, expression)).toEqual([0]);
  });

  test("reports missing names with the current frame's columns, even after a match", () => {
    const atoms = new Block();
    atoms.set("charge", Float64Array.of(1, -1));
    atoms.set("type", ["Na", "Cl"]);
    atoms.set("velocity", Float64Array.of(1, 2, 3, 4, 5, 6), [2, 3]);
    const frame = new Frame();
    frame.set("atoms", atoms);

    for (const expression of [
      "charge > 0 || typo",
      'atom["typo"]',
      "velocity > 1",
    ]) {
      expect(() =>
        ExpressionSelector.selectFromFrame(frame, expression),
      ).toThrow(/(?:typo|velocity).*(?:charge.*type|type.*charge)/);
    }
    frame.get("atoms").set("typo", Int32Array.of(0, 1));
    expect(
      ExpressionSelector.selectFromFrame(frame, "charge > 0 || typo"),
    ).toEqual([0, 1]);
  });
});

describe("expression name collisions", () => {
  test.each([
    "Array.of(0, 2).includes(index)",
    "Uint32Array.of(0, 2).includes(index)",
    "Float32Array.of(x, y, z).some(value => value < 0)",
  ])("preserves standard array helpers in %s", (expression) => {
    const frame = new Frame();
    try {
      const atoms = frame.createBlock("atoms");
      const x = Float64Array.of(-1, 1, -2);
      atoms.set("x", x);
      atoms.set("y", Float64Array.of(0, 0, 0));
      atoms.set("z", Float64Array.of(0, 0, 0));
      atoms.set("element", ["C", "C", "C"]);

      const evaluate = ExpressionSelector.compile(expression);
      const rows = [0, 1, 2].filter((i) => evaluate({}, x[i], 0, 0, "C", i, i));
      expect(rows).toEqual([0, 2]);
      expect(ExpressionSelector.selectFromFrame(frame, expression)).toEqual(
        rows,
      );
    } finally {
      frame.free();
    }
  });

  test.each([
    'atom.element === "C"',
    "atom.atomId === 0",
  ])("preserves the legacy selection for %s", (expression) => {
    const frame = new Frame();
    try {
      const atoms = frame.createBlock("atoms");
      atoms.set("x", Float64Array.of(-1, 1));
      atoms.set("y", Float64Array.of(0, 0));
      atoms.set("z", Float64Array.of(0, 0));
      atoms.set("atomic_number", BigUint64Array.of(6n, 8n));
      atoms.set("element", ["O", "C"]);
      atoms.set("atomId", Int32Array.of(1, 0));

      expect(
        ExpressionSelector.selectFromFrame(
          frame,
          'element === "C" && id === 0',
        ),
      ).toEqual([0]);
      expect(ExpressionSelector.selectFromFrame(frame, expression)).toEqual([
        0,
      ]);
    } finally {
      frame.free();
    }
  });

  const inherited = ["constructor", "toString", "__proto__"];

  test("reads actual columns that share names with inherited properties", () => {
    const frame = new Frame();
    try {
      const atoms = frame.createBlock("atoms");
      for (const key of inherited) {
        atoms.set(key, Int32Array.of(1, 2));
        const expression = `${key} === 2 && atom["${key}"] === 2`;
        expect(ExpressionSelector.selectFromFrame(frame, expression)).toEqual([
          1,
        ]);
      }
    } finally {
      frame.free();
    }
  });

  test.each(inherited)("rejects missing atom column %s", (key) => {
    const frame = new Frame();
    try {
      const atoms = frame.createBlock("atoms");
      atoms.set("charge", Float64Array.of(-1, 1));
      for (const expression of [`atom["${key}"] === 2`, `${key} === 2`]) {
        expect(() =>
          ExpressionSelector.selectFromFrame(frame, expression),
        ).toThrow(new RegExp(`${key}.*charge`));
      }
    } finally {
      frame.free();
    }
  });

  test("a host global cannot stand in for a missing atom name column", () => {
    const frame = new Frame();
    const previous = Object.getOwnPropertyDescriptor(globalThis, "name");
    try {
      // Browsers provide a global name even on frames without atom names.
      Object.defineProperty(globalThis, "name", {
        configurable: true,
        value: "CA",
      });
      const expression = 'name === "CA" && Math.abs(charge) === 1';
      const atoms = frame.createBlock("atoms");
      atoms.set("charge", Float64Array.of(-1, 1));
      atoms.set("name", ["N", "CA"]);
      expect(ExpressionSelector.selectFromFrame(frame, expression)).toEqual([
        1,
      ]);
      const unnamed = new Block();
      unnamed.set("charge", Float64Array.of(-1, 1));
      frame.set("atoms", unnamed);
      expect(() =>
        ExpressionSelector.selectFromFrame(frame, expression),
      ).toThrow(/name.*charge/);
    } finally {
      if (previous) Object.defineProperty(globalThis, "name", previous);
      else Reflect.deleteProperty(globalThis, "name");
      frame.free();
    }
  });
});
