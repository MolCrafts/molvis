import type { Frame } from "@molcrafts/molvis-core/molrs";
import type { MolvisApp } from "../app";
import { DrawBondModifier } from "../pipeline/draw_bond";
import type { SelectionState } from "../selection_manager";
import type { Command } from "./base";
import { CompositeCommand } from "./composite";
import { DeleteAtomCommand, DeleteBondCommand } from "./draw";

/** Invert the dense row numbering used by materializeFrameFromScene. */
function originalIds(rows: Set<number>, deleted: Set<number>): number[] {
  const holes = [...deleted].sort((a, b) => a - b);
  let skipped = 0;
  return [...rows]
    .sort((a, b) => a - b)
    .map((row) => {
      while (skipped < holes.length && holes[skipped] <= row + skipped)
        skipped++;
      return row + skipped;
    });
}

class DeleteSelectedCommand extends CompositeCommand {
  private before = this.app.system.frame;
  private readonly trajectory = this.app.system.trajectory;
  private readonly frameIndex = this.trajectory?.currentIndex;
  private committed = false;
  private removedAtoms = new Set<number>();
  private removedBonds = new Set<number>();

  constructor(
    app: MolvisApp,
    commands: Command[],
    private restoreFrame: (frame: Frame) => Promise<void>,
  ) {
    super(app, commands);
  }

  override async do(): Promise<void> {
    // Redraws between undo and redo put the render slots back in frame space.
    this.before = this.app.system.frame;
    this.app.world.sceneIndex.promoteFrameToEditPool();
    await super.do();
    this.restoreBondVisibility();
    const { atoms, bonds } = this.app.world.sceneIndex.metaRegistry;
    this.removedAtoms = new Set(atoms.deleted);
    this.removedBonds = new Set(bonds.deleted);
    // Later commands refer to dense ids if a pick committed this deletion.
    if (this.committed) await this.app.commitScene();
  }

  override async undo(): Promise<Command> {
    const { system } = this.app;
    if (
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
        atoms: originalIds(sm.getSelectedAtomIds(), this.removedAtoms),
        bonds: originalIds(sm.getSelectedBondIds(), this.removedBonds),
      });
      await this.restoreFrame(this.before);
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
  restoreFrame: (frame: Frame) => Promise<void>,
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
