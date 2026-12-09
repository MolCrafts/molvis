import type { Block } from "@molcrafts/molvis-core/molrs";
import { atomIdentities, rowsOfIdentities } from "./pipeline/atom_identity";

/**
 * Selection state taken before a structural (topology) update, by atom
 * identity (see `pipeline/atom_identity.ts`) rather than drawn row, so it
 * can be put back on the same atoms once rows have shifted.
 */
export interface StructuralSelectionSnapshot {
  /** Identities of the selected atoms. */
  atoms: number[];
  hasExpressionSelection: boolean;
}

/**
 * Minimal selection surface the reconciler depends on. Declaring it here
 * (instead of importing the concrete `SelectionManager`) keeps the
 * reconciliation logic unit-testable without a BabylonJS scene.
 */
export interface ReconcilableSelection {
  getSelectedAtomIds(): Iterable<number>;
  hasExpressionSelectionContext(): boolean;
  reapplyLastExpression(): boolean;
  clearSelection(): void;
  replaceAtomsByIds(ids: Iterable<number>): void;
}

/**
 * Identities of drawn atoms `ids` over the drawn `atoms`; an atom past its
 * rows (added on the canvas) is its own identity.
 */
export function identitiesOfDrawnAtoms(
  atoms: Block | null,
  ids: Iterable<number>,
): number[] {
  const identities = atoms ? atomIdentities(atoms) : [];
  return [...ids].map((id) => identities[id] ?? id);
}

/** Capture the selection, by identity over the drawn `atoms`. */
export function captureStructuralSelectionSnapshot(
  selection: ReconcilableSelection,
  atoms: Block | null,
): StructuralSelectionSnapshot {
  return {
    atoms: identitiesOfDrawnAtoms(atoms, selection.getSelectedAtomIds()),
    hasExpressionSelection: selection.hasExpressionSelectionContext(),
  };
}

/**
 * Restore the selection over the newly drawn `atoms`:
 * - An expression selection is re-evaluated (cleared if that fails).
 * - A manual selection goes back on the atoms with its identities; those
 *   no longer drawn drop out.
 */
export function reconcileSelectionAfterStructuralUpdate(
  selection: ReconcilableSelection,
  snapshot: StructuralSelectionSnapshot,
  atoms: Block | null,
): void {
  if (snapshot.hasExpressionSelection) {
    if (!selection.reapplyLastExpression()) {
      selection.clearSelection();
    }
    return;
  }
  const rows = atoms ? rowsOfIdentities(atoms, snapshot.atoms) : [];
  if (rows.length === 0) {
    selection.clearSelection();
    return;
  }
  selection.replaceAtomsByIds(rows);
}
