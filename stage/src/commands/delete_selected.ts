import type { MolvisApp } from "../app";
import { DrawBondModifier } from "../pipeline/draw_bond";
import type { SelectionState } from "../selection_manager";
import type { Command } from "./base";
import { CompositeCommand } from "./composite";
import { DeleteAtomCommand, DeleteBondCommand } from "./draw";

class DeleteSelectedCommand extends CompositeCommand {
  override async do(): Promise<void> {
    // Only edit-pool entities can be removed; a redraw between undo and redo
    // puts them back in the frame segment.
    this.app.world.sceneIndex.promoteFrameToEditPool();
    await super.do();
    this.restoreBondVisibility();
  }

  override async undo(): Promise<Command> {
    await super.undo();
    this.restoreBondVisibility();
    return this;
  }

  /** An edit shows every layer it uploads, also one the user switched off. */
  private restoreBondVisibility(): void {
    for (const layer of this.app.modifierPipeline.modifiers()) {
      if (layer instanceof DrawBondModifier && !layer.enabled) {
        layer.applyVisibility(this.app.primary, false);
      }
    }
  }
}

/** Only rendered logical ids can participate in an undoable canvas edit. */
export function deleteSelectedCommand(
  app: MolvisApp,
  selection: SelectionState,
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
  return commands.length ? new DeleteSelectedCommand(app, commands) : null;
}
