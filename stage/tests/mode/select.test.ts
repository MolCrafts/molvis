import type { PointerInfo } from "@babylonjs/core";
import { isMac } from "@molcrafts/molvis-core/platform";
import { expect, it } from "@rstest/core";
import "../setup_wasm";
import { readFrames } from "../../src/io/reader";
import { SelectMode } from "../../src/mode/select";
import { SceneIndex } from "../../src/scene_index";
import { SelectionManager } from "../../src/selection_manager";

const pdb = `ATOM      1  N   ALA A   1       1.000   2.000   3.000  1.00 10.00           N
ATOM      2  CA  ALA A   1       2.450   2.000   3.000  1.00 10.00           C
ATOM      3  N   GLY A   2       3.000   4.000   5.000  1.00 10.00           N
ATOM      4  CA  GLY A   2       4.450   4.000   5.000  1.00 10.00           C
CONECT    1    2
END
`;

it("extends atom, bond and ribbon clicks into the active selection with Shift", async () => {
  const [frame] = readFrames(pdb, "residues.pdb");
  try {
    const sceneIndex = new SceneIndex();
    const { atoms, bonds } = sceneIndex.metaRegistry;
    atoms.setFrame(frame);
    bonds.setFrame(frame);
    const sm = new SelectionManager(sceneIndex);
    let active = sm.getState();
    let hit: unknown;
    const app = {
      system: { frame },
      world: { sceneIndex, selectionManager: sm, scene: {} },
      pickAtPointer: () => hit,
      writeLiveSelectionToActive() {
        active = sm.getState();
      },
    };
    // Exercise the pointer handler without installing browser listeners.
    const mode: SelectMode = Object.create(SelectMode.prototype, {
      _app: { value: app },
    });
    const click = (target: unknown, event = {}) => {
      hit = target;
      return mode._on_left_up({ event } as PointerInfo);
    };
    const shift = { shiftKey: true };
    const toggle = { ctrlKey: !isMac, metaKey: isMac };
    const atom = { type: "atom", metadata: atoms.getMeta(0) };
    const bond = { type: "bond", metadata: bonds.getMeta(0) };
    const ribbon = { type: "ribbon", chainId: "A", resSeq: 2 };

    await click(atom);
    await click(bond, shift);
    expect(active.bonds).toEqual(new Set([0]));
    expect(active.atoms).toEqual(new Set([0]));
    await click({ type: "atom", metadata: atoms.getMeta(1) }, shift);
    await click(ribbon, shift);
    expect(active.atoms).toEqual(new Set([0, 1, 2, 3]));
    expect(active.bonds).toEqual(new Set([0]));

    for (const target of [atom, bond, ribbon, { type: "empty" }, null]) {
      await click(target, shift);
      expect(sm.getState().atoms).toEqual(new Set([0, 1, 2, 3]));
      expect(sm.getState().bonds).toEqual(new Set([0]));
    }
    await click(ribbon, { ...shift, ...toggle });
    expect(active.atoms).toEqual(new Set([0, 1]));
    await click(atom, toggle);
    expect(active.atoms).toEqual(new Set([1]));
    await click(bond);
    expect(active.atoms.size).toBe(0);
    expect(active.bonds).toEqual(new Set([0]));
    await click(null);
    expect(active.bonds.size).toBe(0);
  } finally {
    frame.free();
  }
});
