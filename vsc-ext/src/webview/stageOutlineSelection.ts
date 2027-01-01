import type { HostToWebviewMessage } from "../protocol";

type SelectAtoms = Extract<HostToWebviewMessage, { type: "selectAtoms" }>;

interface OutlineObject {
  sceneIndex: {
    meshRegistry: {
      getAtomState(): { getIndex(id: number): number | undefined } | null;
    };
    metaRegistry: { atoms: { frameBlock: { nRows: number } | null } };
  };
  selection: { replaceAtomsByIds(ids: Iterable<number>): void };
}

/**
 * Select the atoms behind an outline node. A frame atom's scene id is its row,
 * but only the receiving view knows which rows are on its canvas: unplaced
 * and deleted atoms have no instance and must not enter the selection.
 * A whole-frame range is expanded here, so it costs two numbers on the wire.
 */
export function replaceOutlineSelection(
  { sceneIndex, selection }: OutlineObject,
  { indices, range }: SelectAtoms,
): void {
  if (indices ? !indices.length : !range || range.end <= range.start) return;
  const atoms = sceneIndex.meshRegistry.getAtomState();
  const rows = sceneIndex.metaRegistry.atoms.frameBlock?.nRows ?? 0;
  const ids: number[] = [];
  const add = (row: number) => {
    if (row < rows && atoms?.getIndex(row) !== undefined) ids.push(row);
  };
  if (indices) indices.forEach(add);
  else if (range) {
    const end = Math.min(rows, range.end);
    for (let row = Math.max(0, range.start); row < end; row++) add(row);
  }
  selection.replaceAtomsByIds(ids);
}
