import "../setup_wasm";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { expect, it } from "@rstest/core";
import { ClusterModifier } from "../../src/modifiers/ClusterModifier";
import { createDefaultContext, SelectionMask } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";

it("writes an all-unassigned cluster mask when its scope is empty", () => {
  const atoms = new Block();
  atoms.set("x", new Float64Array([0, 1]));
  atoms.set("y", new Float64Array(2));
  atoms.set("z", new Float64Array(2));
  const frame = new Frame();
  frame.set("atoms", atoms);
  const context = createDefaultContext(frame, {} as MolecularObject);
  context.currentSelection = SelectionMask.none(2);
  const modifier = new ClusterModifier();
  modifier.selectionScopeId = "empty";
  modifier.setColorScene(false);

  const output = modifier.apply(frame, context);
  const mask = output.get("atoms").copy(modifier.columnName) as Int32Array;
  expect([...mask]).toEqual([-1, -1]);
  expect(frame.get("atoms").has(modifier.columnName)).toBe(false);
});
