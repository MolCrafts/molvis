import type { Molvis } from "@molcrafts/molvis-stage";

export function getSelectedAtomIndices(app: Molvis): number[] {
  const selection = app.primary.selection.getState();
  return [...selection.atoms];
}
