import type { MolvisApp } from "../app";
import type { SelectionState } from "../selection_manager";
import type { Command } from "./base";
import { CompositeCommand } from "./composite";
import { DeleteAtomCommand, DeleteBondCommand } from "./draw";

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
  return commands.length ? new CompositeCommand(app, commands) : null;
}
