import "../setup_wasm";
import { readFileSync } from "node:fs";
import type { PointerInfo } from "@babylonjs/core";
import { readSdf } from "@molcrafts/molvis-core/molrs";
import { isMac } from "@molcrafts/molvis-core/platform";
import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import { readBackboneBlock } from "../../src/artist/ribbon/backbone_block";
import { DeleteAtomCommand } from "../../src/commands/draw";
import { readFrames } from "../../src/io/reader";
import { ModeType } from "../../src/mode/base";
import { SelectMode } from "../../src/mode/select";
import { SelectModifier } from "../../src/modifiers/SelectModifier";
import { MemoryDataSource } from "../../src/pipeline";
import { DrawAtomModifier } from "../../src/pipeline/draw_atom";
import { DrawBondModifier } from "../../src/pipeline/draw_bond";
import { DrawRibbonModifier } from "../../src/pipeline/draw_ribbon";
import type { PipelineContext } from "../../src/pipeline/types";
import { SceneIndex } from "../../src/scene_index";
import { SelectionManager } from "../../src/selection_manager";
import { liveApp } from "../live_app";

rstest.mock("../../src/dom_helpers", () => ({}));
rstest.mock("../../src/ui/manager", () => ({}));
rstest.mock("../../src/artist/material_factory", () => ({
  createImpostorMaterial: () => null,
  compileShaderMaterial: async () => {},
}));

const aspirin = readFileSync(
  new URL("../../../docs/assets/aspirin.sdf", import.meta.url),
  "utf8",
);

// Use the actual keyboard handler, frame layers, edit pool and history.
async function fixture(atoms: number[], bonds: number[], expression?: string) {
  const frame = readSdf(aspirin);
  const app = liveApp();
  const { system, pipeline, sceneIndex, selection } = app.primary;
  const source = new MemoryDataSource(frame);
  system.trajectory = source.trajectory;
  pipeline.addSource(source);
  const active = new SelectModifier(
    "Alpha",
    expression ?? atoms,
    "replace",
    bonds,
  );
  pipeline.addModifier(active);
  const layer = new DrawBondModifier();
  pipeline.addModifier(layer);
  pipeline.addModifier(new DrawAtomModifier());
  await app.applyPipeline({ changeKind: "full" });
  Object.assign(app, { _activeSelectionId: active.id });
  const canvas = { matches: (selector: string) => selector === ":hover" };
  rstest
    .spyOn(app.scene.getEngine(), "getRenderingCanvas")
    .mockReturnValue(canvas as unknown as HTMLCanvasElement);
  const mode: SelectMode = Object.assign(Object.create(SelectMode.prototype), {
    _app: app,
  });
  const keyDown = mode["createKeyboardHandler"]();
  const press = (key: string) =>
    keyDown({ key, preventDefault() {} } as KeyboardEvent);
  selection.apply({ type: "replace", atoms, bonds });
  const history = app.commandManager;
  return { app, press, sceneIndex, selection, history, active, layer };
}

function snapshot(index: SceneIndex) {
  const { atoms, bonds } = index.metaRegistry;
  return {
    atoms: [...atoms.getAllIds()].map((id) => atoms.getMeta(id)),
    bonds: [...bonds.getAllIds()].map((id) => bonds.getMeta(id)),
  };
}

describe("Select mode Delete / Backspace", () => {
  let kit: Awaited<ReturnType<typeof fixture>>;
  afterEach(() => {
    kit.app.artist.dispose();
    kit.app.scene.getEngine().dispose();
  });

  for (const { atoms, bonds, removedBonds } of [
    { atoms: [2], bonds: [], removedBonds: [4] },
    { atoms: [], bonds: [5], removedBonds: [5] },
    { atoms: [2], bonds: [4, 5], removedBonds: [4, 5] },
  ]) {
    it(`deletes the next pick after Delete (atoms [${atoms}], bonds [${bonds}])`, async () => {
      kit = await fixture([0], []);
      const { app, press, sceneIndex, history } = kit;
      await press("Delete");
      const first = snapshot(sceneIndex);
      // As in SelectMode, persist the pick without blocking the keyboard.
      app.primary.selection.apply({ type: "replace", atoms, bonds });
      const pending = app.writeLiveSelectionToActive();
      await press("Backspace");
      await pending;
      const second = snapshot(sceneIndex);
      // Committing a sparse scene can renumber both sets of logical IDs.
      expect(second.atoms.map((a) => a!.position)).toEqual(
        first.atoms
          .filter((a) => !atoms.includes(a!.atomId))
          .map((a) => a!.position),
      );
      expect(second.bonds.map((b) => [b!.start, b!.end])).toEqual(
        first.bonds
          .filter((b) => !removedBonds.includes(b!.bondId))
          .map((b) => [b!.start, b!.end]),
      );
      expect(app.activeSelectionIsNonEmpty()).toBe(false);
      // Saving the pick ended the history the first deletion was in.
      expect(await history.undo()).toBe(true);
      expect(history.canUndo()).toBe(false);
      expect(await history.redo()).toBe(true);
      expect(snapshot(sceneIndex)).toEqual(second);
    });
  }

  for (const atoms of [[42], [99], []]) {
    it(`never deletes the previous region while saving a new pick [${atoms}]`, async () => {
      kit = await fixture([2], []);
      const { app, press, sceneIndex, history } = kit;
      const position = { x: 1, y: 2, z: 3 };
      sceneIndex.createAtom({ atomId: 42, element: "N", position }, new Map());
      const original = snapshot(sceneIndex);
      app.primary.selection.apply({ type: "replace", atoms });
      const pending = app.writeLiveSelectionToActive();
      await press("Delete");
      await pending;
      expect(snapshot(sceneIndex).atoms.map((a) => a!.position)).toEqual(
        original.atoms
          .filter((a) => !atoms.includes(a!.atomId))
          .map((a) => a!.position),
      );
      expect(snapshot(sceneIndex).bonds).toEqual(original.bonds);
      expect(history.canUndo()).toBe(atoms.includes(42));
      expect(app.activeSelectionIsNonEmpty()).toBe(false);
    });
  }

  it("removes incident bonds even after a redraw with the Bonds layer disabled", async () => {
    kit = await fixture([0], []);
    const { layer } = kit;
    const { app, press, sceneIndex, history } = kit;
    await app.setEntryEnabled(layer, false);
    await app.applyPipeline({ changeKind: "full" });
    const before = snapshot(sceneIndex);
    await press("Delete");
    const after = snapshot(sceneIndex);
    expect(after.atoms).toEqual(before.atoms.slice(1));
    expect(after.bonds).toEqual(before.bonds.slice(2));
    expect(await history.undo()).toBe(true);
    expect(snapshot(sceneIndex)).toEqual(before);
    expect(await history.redo()).toBe(true);
    expect(snapshot(sceneIndex)).toEqual(after);
  });

  it("ordinary save reprojects an active expression after element changes", async () => {
    kit = await fixture([0, 1, 2, 3], [], "element O");
    const { app, active, sceneIndex } = kit;
    await app.applyPipeline({ changeKind: "full" });
    expect(app.primary.selection.getSelectedAtomIds()).toEqual(
      new Set([0, 1, 2, 3]),
    );
    sceneIndex.updateAtom(1, 2, { element: "N" });
    sceneIndex.updateAtom(1, 4, { element: "O" });
    await app.commitScene();
    expect(app.selectionSet.get(active.id)?.getIndices()).toEqual([0, 1, 3, 4]);
    expect(app.primary.selection.getSelectedAtomIds()).toEqual(
      new Set([0, 1, 3, 4]),
    );
  });

  for (const mode of ["replace", "add", "remove", "toggle"] as const) {
    it(`ordinary save leaves a manual ${mode} producer intact`, async () => {
      // A bond highlighted between selected atoms is not an explicit pick.
      kit = await fixture([2, 10], []);
      const { app, active } = kit;
      active.mode = mode;
      await app.applyPipeline({ changeKind: "full" });
      const before = app.primary.selection.getState();
      await app.commitScene();
      expect(active.mode).toBe(mode);
      expect(active.selectionSource).toEqual([2, 10]);
      expect(active.selectedBondIds).toEqual([]);
      expect(app.primary.selection.getState()).toEqual(before);
    });
  }

  for (const mode of ["replace", "add", "remove", "toggle"] as const) {
    it(`ordinary save remaps manual ${mode} operands across a deletion`, async () => {
      kit = await fixture([0, 2, 10], [0, 5]);
      const { app, active, sceneIndex } = kit;
      active.mode = mode;
      await app.applyPipeline({ changeKind: "full" });
      // Edit-mode removal of atom 0 also removes bonds 0 and 1. The
      // surviving explicit bond 5 shifts to 3. Bond 4 was only highlighted.
      sceneIndex.promoteFrameToEditPool();
      new DeleteAtomCommand(app, 0).do();
      await app.commitScene();
      const live = app.primary.selection.getState();
      await app.applyPipeline({ changeKind: "full" });
      expect(active.mode).toBe(mode);
      expect(active.selectionSource).toEqual([1, 9]);
      expect(active.selectedBondIds).toEqual([3]);
      expect(app.primary.selection.getState()).toEqual(live);
    });
  }

  it("ordinary save remaps a bonds-only selection before the next redraw", async () => {
    kit = await fixture([], [0, 5]);
    const { app, active, sceneIndex } = kit;
    sceneIndex.promoteFrameToEditPool();
    new DeleteAtomCommand(app, 0).do();
    await app.commitScene();
    expect(app.primary.selection.getSelectedBondIds()).toEqual(new Set([3]));
    await app.applyPipeline({ changeKind: "full" });
    expect(app.primary.selection.getSelectedBondIds()).toEqual(new Set([3]));
    expect(active.selectedBondIds).toEqual([3]);
    expect(active.selectionSource).toEqual([]);
  });

  it("redo after a redraw removes atoms and bonds from the canvas again", async () => {
    kit = await fixture([0], [0, 5]);
    const { app, press, sceneIndex, history } = kit;
    await press("Delete");
    const after = snapshot(sceneIndex);
    expect(await history.undo()).toBe(true);
    await app.applyPipeline({ changeKind: "full" });
    expect(await history.redo()).toBe(true);
    expect(snapshot(sceneIndex)).toEqual(after);
    expect(sceneIndex.getSelectionKeyForAtom(0)).toBeNull();
    for (const id of [0, 1, 5]) {
      expect(sceneIndex.getSelectionKeysForBond(id)).toEqual([]);
    }
  });

  it("Delete removes two adjacent aspirin atoms, their incident bonds and an extra double bond in one step", async () => {
    kit = await fixture([2, 10, 99], [4, 5, 99]);
    const { app, sceneIndex, history, press, active } = kit;
    const before = snapshot(sceneIndex);
    const changes = rstest.fn();
    app.events.on("history-change", changes);
    await press("Delete");
    expect(changes).toHaveBeenCalledTimes(1);
    expect(app.activeSelectionIsNonEmpty()).toBe(false);
    expect(app.selectionSet.get(active.id)?.count() ?? 0).toBe(0);
    expect(active.selectionSource).toEqual([]);
    expect(active.selectedBondIds).toEqual([]);
    const after = snapshot(sceneIndex);
    expect(after.atoms).toEqual(
      before.atoms.filter((a) => ![2, 10].includes(a!.atomId)),
    );
    expect(after.bonds).toEqual(
      before.bonds.filter((b) => ![2, 4, 5, 9].includes(b!.bondId)),
    );
    expect(sceneIndex.hasUnsavedChanges).toBe(true);
    for (let cycle = 0; cycle < 2; cycle++) {
      expect(sceneIndex.getSelectionKeyForAtom(10)).toBeNull();
      expect(sceneIndex.getSelectionKeysForBond(4)).toEqual([]);
      expect(sceneIndex.topology.nBonds).toBe(17);
      expect(await history.undo()).toBe(true);
      expect(history.canUndo()).toBe(false);
      await press("Delete");
      expect(history.canRedo()).toBe(true);
      expect(snapshot(sceneIndex)).toEqual(before);
      expect(sceneIndex.getSelectionKeysForBond(4)).toHaveLength(2);
      expect(sceneIndex.topology.nBonds).toBe(21);
      expect(await history.redo()).toBe(true);
      expect(snapshot(sceneIndex)).toEqual(after);
    }
  });

  it("Backspace removes only selected bonds and keeps their atoms", async () => {
    kit = await fixture([], [4, 5]);
    const { press, sceneIndex, history } = kit;
    const before = snapshot(sceneIndex);
    await press("Backspace");
    expect(snapshot(sceneIndex).atoms).toEqual(before.atoms);
    expect(sceneIndex.topology.nBonds).toBe(19);
    expect(await history.undo()).toBe(true);
    expect(snapshot(sceneIndex)).toEqual(before);
  });

  it("deletes a sparse edit atom without saving it or overwriting a derived selection", async () => {
    kit = await fixture([42], [], "element N");
    const { press, sceneIndex, history, active, app } = kit;
    const atom = { atomId: 42, element: "N", position: { x: 1, y: 2, z: 3 } };
    sceneIndex.createAtom(atom, new Map());
    await press("Delete");
    expect(sceneIndex.metaRegistry.atoms.getMeta(42)).toBeNull();
    expect(active.selectionSource).toBe("element N");
    expect(app.activeSelectionId).not.toBe(active.id);
    expect(app.activeSelectionIsNonEmpty()).toBe(false);
    expect(await history.undo()).toBe(true);
    expect(sceneIndex.metaRegistry.atoms.getMeta(42)).toMatchObject(atom);
  });

  it("skips empty and stale selections without a dirty scene or history", async () => {
    kit = await fixture([99], [88]);
    const { press, sceneIndex, history, app } = kit;
    await press("Delete");
    expect(app.activeSelectionIsNonEmpty()).toBe(false);
    await press("Delete");
    expect(history.canUndo()).toBe(false);
    expect(sceneIndex.hasUnsavedChanges).toBe(false);
  });

  it("keeps a viewer restricted to View and Select read-only", async () => {
    kit = await fixture([10], []);
    const { app, press, history, sceneIndex } = kit;
    app.config.enabledModes = [ModeType.View, ModeType.Select];
    await press("Delete");
    expect(history.canUndo()).toBe(false);
    expect(sceneIndex.topology.nAtoms).toBe(21);
    expect(app.pendingAtomCount).toBe(1);
  });
});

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
    const object = { system: { frame }, sceneIndex, selection: sm };
    const app = {
      primary: object,
      objects: { objects: [object] },
      world: { sceneIndex, scene: {} },
      pickAtPointer: () => hit,
      writeLiveSelectionToActive() {
        active = sm.getState();
      },
    };
    // Exercise the pointer handler without installing browser listeners.
    const mode: SelectMode = Object.create(SelectMode.prototype, {
      _app: { value: app },
    });
    const click = (target: object | null, event = {}) => {
      hit = target && { ...target, object };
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

// Two drawable segments separated by a gap. Chain B has the same residue
// numbers, so matching on sequence number alone would include unrelated atoms.
const splitPdb = `ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 10.00           C
ATOM      2  CA  GLY A   2       3.800   0.000   0.000  1.00 10.00           C
ATOM      3  N   ALA A   8      18.550   0.000   0.000  1.00 10.00           N
ATOM      4  CA  ALA A   8      20.000   0.000   0.000  1.00 10.00           C
ATOM      5  CA  GLY A   9      23.800   0.000   0.000  1.00 10.00           C
ATOM      6  CA  ALA B   1       0.000  10.000   0.000  1.00 10.00           C
ATOM      7  CA  ALA B   8      20.000  10.000   0.000  1.00 10.00           C
CONECT    3    4
END
`;

for (const chain of ["named", "blank", "blank alongside A"]) {
  for (const segment of [0, 1]) {
    it(`Shift-click extends a ${chain} chain on ribbon segment ${segment + 1}`, async () => {
      const input =
        chain === "named" ? splitPdb : splitPdb.replaceAll(" A   ", "     ");
      const [frame] = readFrames(
        chain === "blank alongside A"
          ? input.replaceAll(" B   ", " A   ")
          : input,
        "split.pdb",
      );
      try {
        new DrawRibbonModifier().apply(frame, {
          object: { artist: { drawRibbon() {} } },
        } as unknown as PipelineContext);
        const { chainId, residues } = readBackboneBlock(frame)[segment];
        const { resSeq } = residues[0];
        expect(resSeq).toBe(segment === 0 ? 1 : 8);

        const sceneIndex = new SceneIndex();
        sceneIndex.metaRegistry.atoms.setFrame(frame);
        sceneIndex.metaRegistry.bonds.setFrame(frame);
        const sm = new SelectionManager(sceneIndex);
        sm.apply({ type: "replace", atoms: [1], bonds: [0] });
        let active = sm.getState();
        const object = { system: { frame }, sceneIndex, selection: sm };
        const app = {
          primary: object,
          objects: { objects: [object] },
          world: { sceneIndex, scene: {} },
          pickAtPointer: () => ({ type: "ribbon", object, chainId, resSeq }),
          writeLiveSelectionToActive() {
            active = sm.getState();
          },
        };
        const mode: SelectMode = Object.create(SelectMode.prototype, {
          _app: { value: app },
        });
        await mode._on_left_up({ event: { shiftKey: true } } as PointerInfo);
        const expected = new Set(segment === 0 ? [0, 1] : [1, 2, 3]);
        expect(sm.getSelectedAtomIds()).toEqual(expected);
        expect(active.atoms).toEqual(expected);
        expect(active.bonds).toEqual(new Set([0]));
      } finally {
        frame.free();
      }
    });
  }
}

// Both source chains are continuous. Only a renderer-generated break label
// may be removed when mapping a picked ribbon back to its atoms.
for (const label of ["AB", "A__brk1", "A__brk_tail"]) {
  it(`Shift-click selects the literal mmCIF chain ${label} without selecting A`, async () => {
    const cif = `data_ribbons
loop_
_atom_site.group_PDB
_atom_site.id
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_seq_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
_atom_site.occupancy
_atom_site.B_iso_or_equiv
_atom_site.pdbx_PDB_model_num
ATOM 1 C CA ALA A 1 0.0 0.0 0.0 1.0 20.0 1
ATOM 2 C CA GLY A 2 3.8 0.0 0.0 1.0 20.0 1
ATOM 3 C CA ALA ${label} 1 0.0 9.0 0.0 1.0 20.0 1
ATOM 4 C CA GLY ${label} 2 3.8 9.0 0.0 1.0 20.0 1
`;
    const [frame] = readFrames(cif, "chains.cif");
    try {
      new DrawRibbonModifier().apply(frame, {
        object: { artist: { drawRibbon() {} } },
      } as unknown as PipelineContext);
      const picked = readBackboneBlock(frame).find(
        (chain) => chain.residues[0].ca?.y === 9,
      );
      if (!picked) throw new Error("Missing second ribbon");
      const sceneIndex = new SceneIndex();
      sceneIndex.metaRegistry.atoms.setFrame(frame);
      const sm = new SelectionManager(sceneIndex);
      sm.apply({ type: "replace", atoms: [1] });
      let active = sm.getState();
      const object = { system: { frame }, sceneIndex, selection: sm };
      const app = {
        primary: object,
        objects: { objects: [object] },
        world: { sceneIndex, scene: {} },
        pickAtPointer: () => ({
          type: "ribbon",
          object,
          chainId: picked.chainId,
          resSeq: picked.residues[0].resSeq,
        }),
        writeLiveSelectionToActive() {
          active = sm.getState();
        },
      };
      const mode: SelectMode = Object.create(SelectMode.prototype, {
        _app: { value: app },
      });
      await mode._on_left_up({ event: { shiftKey: true } } as PointerInfo);
      expect(sm.getSelectedAtomIds()).toEqual(new Set([1, 2]));
      expect(active.atoms).toEqual(new Set([1, 2]));
    } finally {
      frame.free();
    }
  });
}
