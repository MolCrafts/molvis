import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { SceneIndex } from "../../src/scene_index";
import {
  ExpressionError,
  ExpressionSelector,
} from "../../src/selection/expression";

function typeOnlyFrame(): Frame {
  // LAMMPS data without element symbols: x/y/z + numeric type only.
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", Float64Array.of(0, 1.5, 3));
  atoms.set("y", new Float64Array(3));
  atoms.set("z", new Float64Array(3));
  atoms.set("type", ["1", "2", "1"]);
  frame.set("atoms", atoms);
  return frame;
}

function sceneWithOneCarbon(): SceneIndex {
  const scene = new SceneIndex();
  scene.metaRegistry.atoms.setEdit(0, {
    type: "atom",
    atomId: 0,
    element: "C",
    position: { x: 0, y: 0, z: 0 },
  });
  return scene;
}

describe("ExpressionSelector", () => {
  it("evaluates a frame that carries no element column", () => {
    expect(
      ExpressionSelector.selectFromFrame(typeOnlyFrame(), "x > 1"),
    ).toEqual([1, 2]);
  });

  it("reports an expression that fails while evaluating a frame", () => {
    const run = () =>
      ExpressionSelector.selectFromFrame(typeOnlyFrame(), "charge > 0");
    expect(run).toThrow(ExpressionError);
    expect(run).toThrow(/charge > 0.*atom 0.*charge is not defined/);
  });

  it("reports an expression that fails while evaluating the canvas", () => {
    const run = () =>
      ExpressionSelector.select(
        sceneWithOneCarbon(),
        "atom.residue.name == 'ALA'",
      );
    expect(run).toThrow(ExpressionError);
    expect(run).toThrow(/atom 0/);
  });

  it("reports a syntax error as an ExpressionError", () => {
    expect(() => ExpressionSelector.compile("x >")).toThrow(ExpressionError);
  });
});
