import { type Frame, Hierarchy } from "@molcrafts/molvis-core/molrs";
import { readRibbonChainIds } from "../artist/ribbon/backbone_block";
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
  const atoms = frame.has("atoms") ? frame.get("atoms") : undefined;
  if (!atoms?.has("chain") || !atoms.has("res_id")) return [];
  const chains = readRibbonChainIds(atoms);
  // Literal mmCIF IDs can themselves end in a ribbon break suffix.
  const chain = chains.includes(chainId) ? chainId : baseChainId(chainId);
  const hierarchy = new Hierarchy(frame);
  try {
    const rows: number[] = [];
    for (let r = 0; r < hierarchy.nResidues; r++) {
      if (hierarchy.residueId(r) !== resSeq) continue;
      const members = hierarchy.residueAtoms(r);
      if (chains[members[0]] === chain) rows.push(...members);
    }
    return rows;
  } finally {
    hierarchy.free();
  }
}
