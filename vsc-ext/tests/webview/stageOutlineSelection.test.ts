import * as assert from "assert";
import { replaceOutlineSelection } from "../../src/webview/stageOutlineSelection";

/** A view of `nRows` frame atoms of which only `shown` are on the canvas. */
function view(shown: number[], nRows = shown.length) {
  const atoms = {
    getIndex(id: number) {
      const slot = shown.indexOf(id);
      return slot < 0 ? undefined : slot;
    },
  };
  return {
    sceneIndex: {
      meshRegistry: { getAtomState: (): typeof atoms | null => atoms },
      metaRegistry: { atoms: { frameBlock: { nRows } } },
    },
    selection: {
      ids: [99],
      replaceAtomsByIds(ids: Iterable<number>) {
        this.ids = [...ids];
      },
    },
  };
}

suite("Stage outline selection", () => {
  test("atom, residue and whole-frame clicks replace the selection", () => {
    const object = view([0, 1, 2]);
    replaceOutlineSelection(object, { type: "selectAtoms", indices: [1] });
    assert.deepStrictEqual(object.selection.ids, [1]);
    replaceOutlineSelection(object, { type: "selectAtoms", indices: [0, 2] });
    assert.deepStrictEqual(object.selection.ids, [0, 2]);
    replaceOutlineSelection(object, {
      type: "selectAtoms",
      range: { start: 0, end: 3 },
    });
    assert.deepStrictEqual(object.selection.ids, [0, 1, 2]);
  });

  test("rows off the canvas are skipped, and a wholly missing node clears", () => {
    const object = view([1, 3], 4);
    replaceOutlineSelection(object, {
      type: "selectAtoms",
      range: { start: 0, end: 9 },
    });
    assert.deepStrictEqual(object.selection.ids, [1, 3]);
    replaceOutlineSelection(object, { type: "selectAtoms", indices: [0, 8] });
    assert.deepStrictEqual(object.selection.ids, []);
  });

  test("a drawn atom is not an outline row", () => {
    const object = view([0, 1, 2], 2);
    replaceOutlineSelection(object, { type: "selectAtoms", indices: [2] });
    assert.deepStrictEqual(object.selection.ids, []);
  });

  test("an empty node keeps the selection; a missing atom layer clears it", () => {
    const object = view([0]);
    replaceOutlineSelection(object, { type: "selectAtoms", indices: [] });
    assert.deepStrictEqual(object.selection.ids, [99]);
    object.sceneIndex.meshRegistry.getAtomState = () => null;
    replaceOutlineSelection(object, { type: "selectAtoms", indices: [0] });
    assert.deepStrictEqual(object.selection.ids, []);
  });
});
