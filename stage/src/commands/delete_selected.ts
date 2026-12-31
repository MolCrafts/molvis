import type { Frame } from "@molcrafts/molvis-core/molrs";
import type { MolvisApp } from "../app";
import { AtomSource, BondSource } from "../entity_source";
import { DrawBondModifier } from "../pipeline/draw_bond";
import type { ImpostorState, SceneIndex } from "../scene_index";
import type { SelectionState } from "../selection_manager";
import type { Command } from "./base";
import { CompositeCommand } from "./composite";
import { DeleteAtomCommand, DeleteBondCommand } from "./draw";

/** Save only the edit overlay. The underlying frame remains its own snapshot. */
function snapshotLayer<T extends AtomSource | BondSource>(
  source: T,
  snapshot: T,
  state: ImpostorState | null,
) {
  snapshot.setFrame(source.frame);
  snapshot.edits = structuredClone(source.edits);
  snapshot.deleted = new Set(source.deleted);
  const buffers = new Map<number, Map<string, Float32Array>>();
  if (state) {
    for (const id of source.edits.keys()) {
      const values = new Map<string, Float32Array>();
      for (const name of state.buffers.keys()) {
        // Picking colors belong to the restored render slot, not the old one.
        if (name === "instancePickingColor") continue;
        const data = state.readAll(id, name);
        if (data) values.set(name, data.slice());
      }
      buffers.set(id, values);
    }
  }
  return { snapshot, buffers };
}

/** Commit enumerates surviving frame rows then sparse edits in insertion order. */
function originalIds(
  rows: Set<number>,
  source: AtomSource | BondSource,
  deleted: Set<number>,
): number[] {
  const result: number[] = [];
  let row = 0;
  for (const id of source.getAllIds()) {
    if (result.length === rows.size) break;
    if (deleted.has(id)) continue;
    if (rows.has(row)) result.push(id);
    row++;
  }
  return result;
}

class PriorEdits {
  readonly atoms;
  readonly bonds;

  constructor(index: SceneIndex) {
    this.atoms = snapshotLayer(
      index.metaRegistry.atoms,
      new AtomSource(),
      index.meshRegistry.getAtomState(),
    );
    this.bonds = snapshotLayer(
      index.metaRegistry.bonds,
      new BondSource(),
      index.meshRegistry.getBondState(),
    );
  }

  restore(index: SceneIndex): void {
    const { atoms, bonds } = this;
    const atomState = index.meshRegistry.getAtomState();
    const bondState = index.meshRegistry.getBondState();
    // No draw step registers a missing layer. Drop the committed slots
    // before restoring a layer that originally consisted only of edits.
    if (!atoms.snapshot.frameBlock?.nRows)
      atomState?.setFrameData(new Map(), 0);
    if (!bonds.snapshot.frameBlock?.nRows)
      bondState?.setFrameData(new Map(), 0);
    index.promoteFrameToEditPool();
    for (const id of bonds.snapshot.deleted) index.unregisterEditBond(0, id);
    for (const id of atoms.snapshot.deleted) index.unregisterEditAtom(0, id);
    for (const [id, meta] of atoms.snapshot.edits) {
      const buffers = atoms.buffers.get(id) ?? new Map();
      if (atomState?.getIndex(id) !== undefined) {
        index.updateAtom(0, id, meta, buffers);
      } else {
        index.createAtom(meta, buffers);
      }
    }
    for (const [id, meta] of bonds.snapshot.edits) {
      // An order change can change the number of render slots for this id.
      if (bondState?.getIndex(id) !== undefined) {
        index.unregisterEditBond(0, id);
      }
      const buffers = bonds.buffers.get(id) ?? new Map();
      index.createBond(
        meta,
        buffers,
        (buffers.get("matrix")?.length ?? 16) / 16,
      );
    }
  }
}

type RestoreFrame = (frame: Frame, restoreEdits: () => void) => Promise<void>;

class DeleteSelectedCommand extends CompositeCommand {
  private before = this.app.system.frame;
  private priorEdits?: PriorEdits;
  private readonly trajectory = this.app.system.trajectory;
  private readonly frameIndex = this.trajectory?.currentIndex;
  private committed = false;
  private removedAtoms = new Set<number>();
  private removedBonds = new Set<number>();

  constructor(
    app: MolvisApp,
    commands: Command[],
    private restoreFrame: RestoreFrame,
  ) {
    super(app, commands);
  }

  override async do(): Promise<void> {
    // Redraws between undo and redo put the render slots back in frame space.
    this.before = this.app.system.frame;
    this.priorEdits = new PriorEdits(this.app.world.sceneIndex);
    this.app.world.sceneIndex.promoteFrameToEditPool();
    await super.do();
    this.restoreBondVisibility();
    const { atoms, bonds } = this.app.world.sceneIndex.metaRegistry;
    this.removedAtoms = new Set(atoms.deleted);
    this.removedBonds = new Set(bonds.deleted);
    // Later commands refer to dense ids if a pick committed this deletion.
    if (this.committed) await this.app.commitScene(true);
  }

  override async undo(): Promise<Command> {
    const { system } = this.app;
    const prior = this.priorEdits;
    if (
      prior &&
      system.trajectory === this.trajectory &&
      system.trajectory?.currentIndex === this.frameIndex &&
      system.frame !== this.before
    ) {
      // Commit packed the survivors into the deleted slots. Restore the
      // original frame as a whole instead of appending conflicting ids.
      this.committed = true;
      const sm = this.app.world.selectionManager;
      sm.apply({
        type: "replace",
        atoms: originalIds(
          sm.getSelectedAtomIds(),
          prior.atoms.snapshot,
          this.removedAtoms,
        ),
        bonds: originalIds(
          sm.getSelectedBondIds(),
          prior.bonds.snapshot,
          this.removedBonds,
        ),
      });
      await this.restoreFrame(this.before, () =>
        prior.restore(this.app.world.sceneIndex),
      );
    } else {
      await super.undo();
      this.restoreBondVisibility();
    }
    return this;
  }

  private restoreBondVisibility(): void {
    for (const layer of this.app.modifierPipeline.modifiers()) {
      if (layer instanceof DrawBondModifier && !layer.enabled) {
        layer.applyVisibility(this.app, false);
      }
    }
  }
}

/** Only rendered logical ids can participate in an undoable canvas edit. */
export function deleteSelectedCommand(
  app: MolvisApp,
  selection: SelectionState,
  restoreFrame: RestoreFrame,
): CompositeCommand | null {
  const { meshRegistry, metaRegistry } = app.world.sceneIndex;
  const atoms = meshRegistry.getAtomState();
  const bonds = meshRegistry.getBondState();
  const commands: Command[] = [];

  // Remove explicit bonds first. DeleteAtomCommand then sees only remaining
  // incident edges, including an edge shared by two selected atoms just once.
  // Reverse execution restores both endpoints before their shared bond.
  for (const id of selection.bonds) {
    if (bonds?.getIndex(id) !== undefined && metaRegistry.bonds.getMeta(id)) {
      commands.push(new DeleteBondCommand(app, id));
    }
  }
  for (const id of selection.atoms) {
    if (atoms?.getIndex(id) !== undefined && metaRegistry.atoms.getMeta(id)) {
      commands.push(new DeleteAtomCommand(app, id));
    }
  }
  return commands.length
    ? new DeleteSelectedCommand(app, commands, restoreFrame)
    : null;
}
