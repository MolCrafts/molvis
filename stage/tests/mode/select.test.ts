import "../setup_wasm";
import { readFileSync } from "node:fs";
import type { Mesh, PointerInfo, Scene } from "@babylonjs/core";
import { readSdf } from "@molcrafts/molvis-core/molrs";
import { isMac } from "@molcrafts/molvis-core/platform";
import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import { MolvisApp } from "../../src/app";
import { Artist } from "../../src/artist";
import { buildAtomBuffers } from "../../src/artist/atom_buffer";
import { AtomLabels } from "../../src/artist/atom_labels";
import { buildBondBuffers } from "../../src/artist/bond_buffer";
import { readBackboneBlock } from "../../src/artist/ribbon/backbone_block";
import { StyleManager } from "../../src/artist/style_manager";
import { DeleteAtomCommand } from "../../src/commands/draw";
import { CommandManager } from "../../src/commands/manager";
import { EventEmitter } from "../../src/events";
import { readFrames } from "../../src/io/reader";
import { ModeType } from "../../src/mode/base";
import { SelectMode } from "../../src/mode/select";
import { SelectModifier } from "../../src/modifiers/SelectModifier";
import {
  MemoryDataSource,
  ModifierPipeline,
  PipelineEvents,
} from "../../src/pipeline";
import { DrawAtomModifier } from "../../src/pipeline/draw_atom";
import { DrawBondModifier } from "../../src/pipeline/draw_bond";
import { DrawRibbonModifier } from "../../src/pipeline/draw_ribbon";
import { type PipelineContext, SelectionMask } from "../../src/pipeline/types";
import { SceneIndex } from "../../src/scene_index";
import { SelectionManager } from "../../src/selection_manager";
import { System } from "../../src/system";

rstest.mock("../../src/dom_helpers", () => ({}));
rstest.mock("../../src/ui/manager", () => ({}));

const aspirin = readFileSync(
  new URL("../../../docs/assets/aspirin.sdf", import.meta.url),
  "utf8",
);

// Use the actual keyboard handler, frame layers, edit pool and history.
// Skip DOM construction and GPU uploads.
function fixture(atoms: number[], bonds: number[], expression?: string) {
  const frame = readSdf(aspirin);
  const sceneIndex = new SceneIndex();
  const selectionManager = new SelectionManager(sceneIndex);
  const styles = new StyleManager({} as Scene);
  const atomBlock = frame.get("atoms");
  const bondBlock = frame.get("bonds");
  const atomData = buildAtomBuffers(atomBlock, styles, 1);
  const bondData = buildBondBuffers(
    bondBlock,
    atomBlock,
    atomData.buffers.get("instanceColor")!,
    2,
  )!;
  sceneIndex.registerAtomFrame({
    frame,
    block: atomBlock,
    mesh: { uniqueId: 1 } as Mesh,
    ...atomData,
  });
  sceneIndex.registerBondFrame({
    frame,
    block: bondBlock,
    mesh: { uniqueId: 2 } as Mesh,
    ...bondData,
  });
  const active = new SelectModifier(
    "Alpha",
    expression ?? atoms,
    "replace",
    bonds,
  );
  const pipeline = new ModifierPipeline();
  pipeline.addModifier(active);
  const canvas = { matches: (selector: string) => selector === ":hover" };
  const scene = { getEngine: () => ({ getRenderingCanvas: () => canvas }) };
  const app: MolvisApp = Object.assign(Object.create(MolvisApp.prototype), {
    _config: {},
    _system: { frame },
    _world: { sceneIndex, selectionManager, scene },
    _styleManager: styles,
    _activeSelectionId: active.id,
    _modifierPipeline: pipeline,
    _writeLiveInFlight: Promise.resolve(),
    _lastSelectionSet: new Map([
      [active.id, SelectionMask.fromIndices(atomBlock.nRows, atoms)],
    ]),
    events: new EventEmitter(),
  });
  const history = new CommandManager(app);
  Object.assign(app, {
    commandManager: history,
    artist: Object.assign(Object.create(Artist.prototype), {
      app,
      _atomLabels: new AtomLabels({ mode: "none" }),
      ensureShadersForVisibleGeometry: async () => {},
      applySceneIndexToMeshes: () => {},
    }),
  });
  const mode: SelectMode = Object.assign(Object.create(SelectMode.prototype), {
    _app: app,
  });
  const keyDown = mode["createKeyboardHandler"]();
  const press = (key: string) =>
    keyDown({ key, preventDefault() {} } as KeyboardEvent);
  selectionManager.apply({ type: "replace", atoms, bonds });
  return { app, press, sceneIndex, history, active, frame };
}

// A pick after a pending scene edit can run commitScene and redraw both layers.
function enableRebuilds({ app, frame }: ReturnType<typeof fixture>) {
  const source = new MemoryDataSource(frame);
  const system = new System();
  system.trajectory = source.trajectory;
  Object.assign(app, { _system: system });
  const pipeline = app.modifierPipeline;
  pipeline.addSource(source);
  const bondLayer = new DrawBondModifier();
  pipeline.addModifier(bondLayer);
  pipeline.addModifier(new DrawAtomModifier());
  pipeline.on(PipelineEvents.COMPUTED, ({ context }) => {
    Object.assign(app, { _lastSelectionSet: new Map(context.selectionSet) });
  });
  Object.assign(app.world, {
    highlighter: { discardSavedOriginals() {}, invalidateAndRebuild() {} },
  });
  Object.assign(app.artist, {
    atomMesh: { uniqueId: 1, setEnabled() {} },
    bondMesh: { uniqueId: 2, setEnabled() {} },
    labelRenderer: { setConfig() {}, clearLabels() {} },
  });
  return bondLayer;
}

function snapshot(index: SceneIndex) {
  const { atoms, bonds } = index.metaRegistry;
  return {
    atoms: [...atoms.getAllIds()].map((id) => atoms.getMeta(id)),
    bonds: [...bonds.getAllIds()].map((id) => bonds.getMeta(id)),
  };
}

describe("Select mode Delete / Backspace", () => {
  let kit: ReturnType<typeof fixture>;
  afterEach(() => {
    const current = kit.app.system.frame;
    if (current !== kit.frame) current.free();
    kit.frame.free();
  });

  for (const { atoms, bonds, removedBonds } of [
    { atoms: [2], bonds: [], removedBonds: [4] },
    { atoms: [], bonds: [5], removedBonds: [5] },
    { atoms: [2], bonds: [4, 5], removedBonds: [4, 5] },
  ]) {
    it(`deletes the next pick after Delete (atoms [${atoms}], bonds [${bonds}])`, async () => {
      kit = fixture([0], []);
      enableRebuilds(kit);
      const { app, press, sceneIndex, history } = kit;
      await press("Delete");
      const first = snapshot(sceneIndex);
      // As in SelectMode, persist the pick without blocking the keyboard.
      app.world.selectionManager.apply({ type: "replace", atoms, bonds });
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
      expect(await history.undo()).toBe(true);
      expect(history.canUndo()).toBe(true);
      expect(await history.redo()).toBe(true);
      expect(snapshot(sceneIndex)).toEqual(second);
    });
  }

  for (const atoms of [[42], [99], []]) {
    it(`never deletes the previous region while saving a new pick [${atoms}]`, async () => {
      kit = fixture([2], []);
      enableRebuilds(kit);
      const { app, press, sceneIndex, history } = kit;
      const position = { x: 1, y: 2, z: 3 };
      sceneIndex.createAtom({ atomId: 42, element: "N", position }, new Map());
      const original = snapshot(sceneIndex);
      app.world.selectionManager.apply({ type: "replace", atoms });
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
    kit = fixture([0], []);
    const layer = enableRebuilds(kit);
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

  it("undo after another pick restores all original atom and bond IDs", async () => {
    kit = fixture([0], [0, 5]);
    enableRebuilds(kit);
    const { app, press, sceneIndex, history } = kit;
    const before = snapshot(sceneIndex);
    await press("Delete");
    app.world.selectionManager.apply({ type: "replace", atoms: [2] });
    await app.writeLiveSelectionToActive();
    expect(await history.undo()).toBe(true);
    expect(snapshot(sceneIndex)).toEqual(before);
    expect(app.world.selectionManager.getSelectedAtomIds()).toEqual(
      new Set([2]),
    );
    expect(kit.active.selectionSource).toEqual([2]);
    expect(await history.redo()).toBe(true);
    expect(app.world.selectionManager.getSelectedAtomIds()).toEqual(
      new Set([1]),
    );
    expect(await history.undo()).toBe(true);
    expect(snapshot(sceneIndex)).toEqual(before);
    expect(kit.active.selectionSource).toEqual([2]);
  });

  for (const deleted of [42, 0]) {
    it(`undo after another pick preserves prior edits when deleting atom ${deleted}`, async () => {
      kit = fixture([deleted], []);
      enableRebuilds(kit);
      const { app, press, sceneIndex, history } = kit;
      const position = { x: 1, y: 2, z: 3 };
      sceneIndex.createAtom({ atomId: 42, element: "N", position }, new Map());
      sceneIndex.updateAtom(1, 2, { element: "S" });
      const before = snapshot(sceneIndex);
      await press("Delete");
      expect(sceneIndex.metaRegistry.atoms.getMeta(deleted)).toBeNull();
      const picked = deleted === 42 ? 2 : 42;
      app.world.selectionManager.apply({ type: "replace", atoms: [picked] });
      await app.writeLiveSelectionToActive();
      const committed = snapshot(sceneIndex);
      expect(await history.undo()).toBe(true);
      expect(snapshot(sceneIndex)).toEqual(before);
      expect(app.world.selectionManager.getSelectedAtomIds()).toEqual(
        new Set([picked]),
      );
      expect(kit.active.selectionSource).toEqual([picked]);
      expect(await history.redo()).toBe(true);
      expect(snapshot(sceneIndex)).toEqual(committed);
    });
  }

  it("restores sparse bonds, their render slots and prior deletions across a pick", async () => {
    kit = fixture([0], []);
    enableRebuilds(kit);
    const { app, press, history, sceneIndex } = kit;
    sceneIndex.promoteFrameToEditPool();
    sceneIndex.unregisterEditBond(2, 5);
    const matrix = Float32Array.from({ length: 32 }, (_, i) => i + 1);
    sceneIndex.createBond(
      {
        bondId: 47,
        atomId1: 3,
        atomId2: 11,
        bondType: 2,
        bondNumber: 2,
        start: sceneIndex.metaRegistry.atoms.getMeta(3)!.position,
        end: sceneIndex.metaRegistry.atoms.getMeta(11)!.position,
      },
      new Map([["matrix", matrix]]),
      2,
    );
    const before = snapshot(sceneIndex);
    await press("Delete");
    app.world.selectionManager.apply({ type: "replace", bonds: [47] });
    await app.writeLiveSelectionToActive();
    const committed = snapshot(sceneIndex);
    for (let cycle = 0; cycle < 2; cycle++) {
      expect(await history.undo()).toBe(true);
      expect(snapshot(sceneIndex)).toEqual(before);
      expect(sceneIndex.hasUnsavedChanges).toBe(true);
      expect(sceneIndex.getSelectionKeysForBond(5)).toEqual([]);
      expect(sceneIndex.getSelectionKeysForBond(47)).toHaveLength(2);
      expect(
        sceneIndex.meshRegistry.getBondState()?.readAll(47, "matrix"),
      ).toEqual(matrix);
      expect(app.world.selectionManager.getSelectedBondIds()).toEqual(
        new Set([47]),
      );
      expect(kit.active.selectedBondIds).toEqual([47]);
      expect(await history.redo()).toBe(true);
      expect(snapshot(sceneIndex)).toEqual(committed);
    }
  });

  it("ordinary save reprojects an active expression after element changes", async () => {
    kit = fixture([0, 1, 2, 3], [], "element == 'O'");
    enableRebuilds(kit);
    const { app, active, sceneIndex } = kit;
    await app.applyPipeline({ changeKind: "full" });
    expect(app.world.selectionManager.getSelectedAtomIds()).toEqual(
      new Set([0, 1, 2, 3]),
    );
    sceneIndex.updateAtom(1, 2, { element: "N" });
    sceneIndex.updateAtom(1, 4, { element: "O" });
    await app.commitScene();
    expect(app.selectionSet.get(active.id)?.getIndices()).toEqual([0, 1, 3, 4]);
    expect(app.world.selectionManager.getSelectedAtomIds()).toEqual(
      new Set([0, 1, 3, 4]),
    );
  });

  for (const mode of ["replace", "add", "remove", "toggle"] as const) {
    it(`ordinary save leaves a manual ${mode} producer intact`, async () => {
      // A bond highlighted between selected atoms is not an explicit pick.
      kit = fixture([2, 10], []);
      enableRebuilds(kit);
      const { app, active } = kit;
      active.mode = mode;
      await app.applyPipeline({ changeKind: "full" });
      const before = app.world.selectionManager.getState();
      await app.commitScene();
      expect(active.mode).toBe(mode);
      expect(active.selectionSource).toEqual([2, 10]);
      expect(active.selectedBondIds).toEqual([]);
      expect(app.world.selectionManager.getState()).toEqual(before);
    });
  }

  for (const mode of ["replace", "add", "remove", "toggle"] as const) {
    it(`ordinary save remaps manual ${mode} operands across a deletion`, async () => {
      kit = fixture([0, 2, 10], [0, 5]);
      enableRebuilds(kit);
      const { app, active, sceneIndex } = kit;
      active.mode = mode;
      await app.applyPipeline({ changeKind: "full" });
      // Edit-mode removal of atom 0 also removes bonds 0 and 1. The
      // surviving explicit bond 5 shifts to 3. Bond 4 was only highlighted.
      sceneIndex.promoteFrameToEditPool();
      new DeleteAtomCommand(app, 0).do();
      await app.commitScene();
      const live = app.world.selectionManager.getState();
      await app.applyPipeline({ changeKind: "full" });
      expect(active.mode).toBe(mode);
      expect(active.selectionSource).toEqual([1, 9]);
      expect(active.selectedBondIds).toEqual([3]);
      expect(app.world.selectionManager.getState()).toEqual(live);
    });
  }

  it("ordinary save remaps a bonds-only selection before the next redraw", async () => {
    kit = fixture([], [0, 5]);
    enableRebuilds(kit);
    const { app, active, sceneIndex } = kit;
    sceneIndex.promoteFrameToEditPool();
    new DeleteAtomCommand(app, 0).do();
    await app.commitScene();
    expect(app.world.selectionManager.getSelectedBondIds()).toEqual(
      new Set([3]),
    );
    await app.applyPipeline({ changeKind: "full" });
    expect(app.world.selectionManager.getSelectedBondIds()).toEqual(
      new Set([3]),
    );
    expect(active.selectedBondIds).toEqual([3]);
    expect(active.selectionSource).toEqual([]);
  });

  it("redo after a redraw removes atoms and bonds from the canvas again", async () => {
    kit = fixture([0], [0, 5]);
    enableRebuilds(kit);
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
    kit = fixture([2, 10, 99], [4, 5, 99]);
    const { app, sceneIndex, history, press, active } = kit;
    const before = snapshot(sceneIndex);
    const changes = rstest.fn();
    app.events.on("history-change", changes);
    await press("Delete");
    expect(changes).toHaveBeenCalledTimes(1);
    expect(app.activeSelectionIsNonEmpty()).toBe(false);
    expect(app.selectionSet.get(active.id)?.count()).toBe(0);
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
      expect(sceneIndex.topology.ecount()).toBe(17);
      expect(await history.undo()).toBe(true);
      expect(history.canUndo()).toBe(false);
      await press("Delete");
      expect(history.canRedo()).toBe(true);
      expect(snapshot(sceneIndex)).toEqual(before);
      expect(sceneIndex.getSelectionKeysForBond(4)).toHaveLength(2);
      expect(sceneIndex.topology.ecount()).toBe(21);
      expect(await history.redo()).toBe(true);
      expect(snapshot(sceneIndex)).toEqual(after);
    }
  });

  it("Backspace removes only selected bonds and keeps their atoms", async () => {
    kit = fixture([], [4, 5]);
    const { press, sceneIndex, history } = kit;
    const before = snapshot(sceneIndex);
    await press("Backspace");
    expect(snapshot(sceneIndex).atoms).toEqual(before.atoms);
    expect(sceneIndex.topology.ecount()).toBe(19);
    expect(await history.undo()).toBe(true);
    expect(snapshot(sceneIndex)).toEqual(before);
  });

  it("deletes a sparse edit atom without saving it or overwriting a derived selection", async () => {
    kit = fixture([42], [], "element N");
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
    kit = fixture([99], [88]);
    const { press, sceneIndex, history, app } = kit;
    await press("Delete");
    expect(app.activeSelectionIsNonEmpty()).toBe(false);
    await press("Delete");
    expect(history.canUndo()).toBe(false);
    expect(sceneIndex.hasUnsavedChanges).toBe(false);
  });

  it("keeps a viewer restricted to View and Select read-only", async () => {
    kit = fixture([10], []);
    const { app, press, history, sceneIndex } = kit;
    app.config.enabledModes = [ModeType.View, ModeType.Select];
    await press("Delete");
    expect(history.canUndo()).toBe(false);
    expect(sceneIndex.topology.vcount()).toBe(21);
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
          app: { artist: { drawRibbon() {} } },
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
        const app = {
          system: { frame },
          world: { sceneIndex, selectionManager: sm, scene: {} },
          pickAtPointer: () => ({ type: "ribbon", chainId, resSeq }),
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
        app: { artist: { drawRibbon() {} } },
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
      const app = {
        system: { frame },
        world: { sceneIndex, selectionManager: sm, scene: {} },
        pickAtPointer: () => ({
          type: "ribbon",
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
