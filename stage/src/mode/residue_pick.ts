import { type Frame, Hierarchy } from "@molcrafts/molvis-core/molrs";
import { baseChainId } from "../artist/ribbon/secondary_structure";

/**
 * Atom rows of the residue a ribbon pick names: chain `chainId` (the
 * ribbon's, whose `__brk{n}` suffix marks a chain split at a gap) and
 * `res_id` `resSeq`. Residues are molrs {@link Hierarchy}'s, so this is the
 * residue `byres` would expand to.
 */
export function residueAtomRows(
  frame: Frame,
  chainId: string,
  resSeq: number,
): number[] {
  const chain = baseChainId(chainId);
  const hierarchy = new Hierarchy(frame);
  try {
    const rows: number[] = [];
    for (let r = 0; r < hierarchy.nResidues; r++) {
      if (hierarchy.residueId(r) !== resSeq) continue;
      const id = hierarchy.chainId(hierarchy.residueChain(r)).trim() || "A";
      if (id === chain) rows.push(...hierarchy.residueAtoms(r));
    }
    return rows;
  } finally {
    hierarchy.free();
  }
}
