import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import { SceneIndex } from "../../src/scene_index";
import { ExpressionSelector } from "../../src/selection/expression";
import { SelectionManager } from "../../src/selection_manager";

function twoAtoms(withProperties: boolean) {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", Float64Array.of(1, 2));
  atoms.set("y", Float64Array.of(0, 0));
  atoms.set("z", Float64Array.of(0, 0));
  if (withProperties) {
    atoms.set("atomId", Int32Array.of(41, 72));
    atoms.set("position", ["inner", "outer"]);
    atoms.set("type", ["CT", "HC"]);
    atoms.set("constructor", ["A", "B"]);
    // The displayed species of deuterium is H, but the file records D.
    atoms.set("atomic_number", BigUint64Array.of(6n, 1n));
    atoms.set("element", ["C", "D"]);
  }
  frame.set("atoms", atoms);
  const scene = new SceneIndex();
  scene.metaRegistry.atoms.setFrame(frame);
  return { frame, scene };
}

describe("atom column names shared with metadata or object properties", () => {
  test.each([
    "atom.atomId === 72 && id === 1 && index === 1",
    "atom.position === 'outer' && x === 2",
    "atom.element === 'D' && element === 'H'",
    "atom.type === 'HC'",
    "atom.constructor === 'B'",
  ])("reads the stored value for %s", (expression) => {
    const { frame, scene } = twoAtoms(true);
    expect({
      pipeline: ExpressionSelector.selectFromFrame(frame, expression),
      live: ExpressionSelector.select(scene, expression),
    }).toEqual({ pipeline: [1], live: [1] });
  });

  const missing = ["type", "element", "constructor", "toString", "charge"];

  test.each(missing)("reports missing atom.%s in a frame", (key) => {
    const { frame } = twoAtoms(false);
    expect(() =>
      ExpressionSelector.selectFromFrame(frame, `atom.${key} === 2`),
    ).toThrow(new RegExp(key));
  });

  test.each(
    missing,
  )("reports missing atom.%s without clearing the live selection", (key) => {
    const { scene } = twoAtoms(false);
    const manager = new SelectionManager(scene);
    manager.selectByExpression("x === 1");
    const previous = manager.getState();
    expect(() => manager.selectByExpression(`atom.${key} === 2`)).toThrow(
      new RegExp(key),
    );
    expect(manager.getState()).toEqual(previous);
  });
});
