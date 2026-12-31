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
    atoms.set("id", BigUint64Array.of(9007199254740992n, 9007199254740993n));
    const frame = new Frame();
    frame.set("atoms", atoms);

    expect(
      ExpressionSelector.selectFromFrame(
        frame,
        'element === "O" && atom.element === "OH" && atom.id === 9007199254740993n',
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
