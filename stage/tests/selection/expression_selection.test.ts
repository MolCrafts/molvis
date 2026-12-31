import { beforeEach, describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { readFrames } from "../../src/io/reader";
import { ExpressionSelectionModifier } from "../../src/modifiers/ExpressionSelectionModifier";
import { SelectModifier } from "../../src/modifiers/SelectModifier";
import { createDefaultContext } from "../../src/pipeline/types";
import { SceneIndex } from "../../src/scene_index";
import { SelectionManager } from "../../src/selection_manager";

test("ExtXYZ charge and res_name select oxygen (row 1) live and in both pipeline modifiers", () => {
  const [frame] = readFrames(
    `4
Properties=species:S:1:pos:R:3:charge:R:1:res_name:S:1
H 0.96 0 0 0.42 HOH
O 0 0 0 -0.84 HOH
H -0.24 0.93 0 0.42 HOH
Cl 4 0 0 -1 CLA
`,
    "water-and-chloride.extxyz",
  );
  const expression = "atom.charge < 0 && atom.res_name === 'HOH'";
  const scene = new SceneIndex();
  const atoms = scene.metaRegistry.atoms;
  atoms.setFrame(frame);
  const manager = new SelectionManager(scene);
  manager.selectByExpression(expression);
  expect([...manager.getSelectedAtomIds()]).toEqual([1]);

  atoms.setAttribute(0, "charge", -0.1);
  atoms.removeEdit(1);
  expect(manager.reapplyLastExpression()).toBe(true);
  expect([...manager.getSelectedAtomIds()]).toEqual([0]);

  for (const modifier of [
    new ExpressionSelectionModifier("water", expression),
    new SelectModifier("water", expression),
  ]) {
    const context = createDefaultContext(frame, {} as MolvisApp);
    modifier.apply(frame, context);
    expect(context.currentSelection.getIndices()).toEqual([1]);
    expect(context.selectionSet.get("water")?.getIndices()).toEqual([1]);
  }

  // The edit still has charge but can no longer read the frame's res_name.
  atoms.setFrame(null);
  const previous = manager.getState();
  expect(manager.reapplyLastExpression()).toBe(false);
  expect(manager.getState()).toEqual(previous);
});

describe("Expression Selection", () => {
  let sceneIndex: SceneIndex;
  let selectionManager: SelectionManager;

  beforeEach(() => {
    sceneIndex = new SceneIndex();
    selectionManager = new SelectionManager(sceneIndex);
    // sceneIndex.metaRegistry.atoms.clear(); // Ensure clean state (Already new instance)

    // Setup mock data
    // We need to register a frame or add edits.
    // Let's use edits for simplicity as it doesn't require complex Block mocking if not needed,
    // but ExpressionSelector iterates sources.
    // SceneIndex.metaRegistry.atoms is an AtomSource.

    // Add 3 atoms
    // Atom 0: C at (0, 0, 0)
    sceneIndex.metaRegistry.atoms.setEdit(0, {
      type: "atom",
      atomId: 0,
      element: "C",
      position: { x: 0, y: 0, z: 0 },
    });

    // Atom 1: O at (10, 0, 0)
    sceneIndex.metaRegistry.atoms.setEdit(1, {
      type: "atom",
      atomId: 1,
      element: "O",
      position: { x: 10, y: 0, z: 0 },
    });

    // Atom 2: H at (5, 5, 0)
    sceneIndex.metaRegistry.atoms.setEdit(2, {
      type: "atom",
      atomId: 2,
      element: "H",
      position: { x: 5, y: 5, z: 0 },
    });

    // Expression selection returns logical atom ids directly; it does not need
    // render-time selection keys or a mesh registry.
  });

  test("Select by element", () => {
    selectionManager.selectByExpression("element == 'C'");
    const selected = selectionManager.getState().atoms;
    expect(selected.size).toBe(1);
    expect(selected.has(0)).toBe(true);
  });

  test("Select by coordinate >", () => {
    selectionManager.selectByExpression("x > 2");
    const selected = selectionManager.getState().atoms;
    expect(selected.size).toBe(2);
    expect(selected.has(1)).toBe(true);
    expect(selected.has(2)).toBe(true);
  });

  test("Select by combined logic", () => {
    selectionManager.selectByExpression("x > 2 && y < 2");
    const selected = selectionManager.getState().atoms;
    expect(selected.size).toBe(1);
    expect(selected.has(1)).toBe(true); // O is at (10, 0, 0) which is y=0 < 2
  });

  test("Select by ID", () => {
    selectionManager.selectByExpression("id == 2");
    const selected = selectionManager.getState().atoms;
    expect(selected.size).toBe(1);
    expect(selected.has(2)).toBe(true);
  });

  test("Select by Index (same as ID for now)", () => {
    selectionManager.selectByExpression("index == 0");
    const selected = selectionManager.getState().atoms;
    expect(selected.size).toBe(1);
    expect(selected.has(0)).toBe(true);
  });

  test("Add to selection", () => {
    selectionManager.selectByExpression("element == 'C'");
    selectionManager.selectByExpression("element == 'O'", "add");
    const selected = selectionManager.getState().atoms;
    expect(selected.size).toBe(2);
    expect(selected.has(0)).toBe(true);
    expect(selected.has(1)).toBe(true);
  });

  test("unknown names preserve the selection and last successful expression", () => {
    selectionManager.selectByExpression("element == 'O'");
    const previous = selectionManager.getState();
    expect(() => selectionManager.selectByExpression("elment == 'C'")).toThrow(
      /elment/,
    );
    expect(() =>
      selectionManager.selectByExpression("id === 0 || atom.chrage < 0"),
    ).toThrow(/chrage/);
    expect(selectionManager.getState()).toEqual(previous);
    expect(selectionManager.reapplyLastExpression()).toBe(true);
    expect([...selectionManager.getSelectedAtomIds()]).toEqual([1]);
  });

  test("a valid expression matching no atoms clears a previous selection", () => {
    selectionManager.replaceAtomsByIds([0, 1]);
    selectionManager.selectByExpression("element === 'Fe'");
    expect(selectionManager.getSelectedAtomIds().size).toBe(0);
  });
});
