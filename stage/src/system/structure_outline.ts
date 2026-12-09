import { AtomSpecies } from "@molcrafts/molvis-core";
import { type Frame, Hierarchy } from "@molcrafts/molvis-core/molrs";

/**
 * Serializable outline for hosts (VS Code tree, future web outline).
 *
 * A node names the atoms it **owns**, and nothing else: an atom owns itself,
 * a residue owns its atoms (its children may be elided when there are many),
 * and a chain or source owns none — a host reads those from the children or
 * from {@link atomRange}. Listing a group's atoms again on the group was pure
 * duplication, and on a 500 000-atom frame it was a 3.4 MB array crossing the
 * host channel on every publish.
 */
export type StructureOutlineNode = {
  id: string;
  label: string;
  kind: "chain" | "residue" | "atom" | "source";
  /** Atoms owned directly by this node. Absent on chain / source nodes. */
  atomIndices?: number[];
  /** Atoms covered, listed or not — what a host shows as "N atoms". */
  atomCount: number;
  /**
   * Contiguous `[start, end)` cover, when the node has one. Lets a host
   * select the whole group with two numbers instead of an index per atom.
   */
  atomRange?: { start: number; end: number };
  children?: StructureOutlineNode[];
};

export type StructureOutline = {
  roots: StructureOutlineNode[];
};

/**
 * Build a chain → residue → atom tree from an atoms block.
 *
 * Chains and residues are molrs {@link Hierarchy}'s — a residue is the atoms
 * sharing `(chain, res_id, icode)`, as the selection language's `byres`
 * groups them. Without residues (no `res_id`) the tree is a flat atom list
 * (capped).
 */
export function buildStructureOutline(
  frame: Frame,
  options?: { maxAtomsListed?: number },
): StructureOutline {
  const maxAtoms = options?.maxAtomsListed ?? 2000;
  const atoms = frame.has("atoms") ? frame.get("atoms") : undefined;
  if (!atoms || atoms.nRows === 0) {
    return { roots: [] };
  }

  const n = atoms.nRows;
  const names =
    atoms.has("name") && atoms.dtype("name") === "string"
      ? (atoms.copy("name") as string[])
      : undefined;
  const elements = new AtomSpecies(atoms).has()
    ? new AtomSpecies(atoms).symbols()
    : undefined;

  const hierarchy = new Hierarchy(frame);
  try {
    if (hierarchy.nResidues === 0) {
      return flatOutline(n, maxAtoms, names, elements);
    }
    const roots: StructureOutlineNode[] = [];
    for (let c = 0; c < hierarchy.nChains; c++) {
      const chain = hierarchy.chainId(c).trim() || "A";
      const residues: StructureOutlineNode[] = [];
      let chainAtoms = 0;
      for (const r of hierarchy.chainResidues(c)) {
        const indices = Array.from(hierarchy.residueAtoms(r));
        chainAtoms += indices.length;
        const resId = hierarchy.residueId(r);
        const icode = hierarchy.residueIcode(r).trim();
        const name = hierarchy.residueName(r).trim() || "UNK";
        residues.push({
          id: `res:${chain}|${resId}|${icode}`,
          label: `${name} ${resId}${icode}`,
          kind: "residue",
          // The residue owns these: its atom children are elided above 40.
          atomIndices: indices,
          atomCount: indices.length,
          children:
            indices.length <= 40
              ? indices.map((i) => atomNode(i, names, elements))
              : undefined,
        });
      }
      roots.push({
        id: `chain:${chain}`,
        label: `Chain ${chain}`,
        kind: "chain",
        atomCount: chainAtoms,
        children: residues,
      });
    }
    return { roots };
  } finally {
    hierarchy.free();
  }
}

/** Atoms 0…n-1 under one source node, the first `maxAtoms` listed. */
function flatOutline(
  n: number,
  maxAtoms: number,
  names: string[] | undefined,
  elements: string[] | undefined,
): StructureOutline {
  const children: StructureOutlineNode[] = [];
  for (let i = 0; i < Math.min(n, maxAtoms); i++) {
    children.push(atomNode(i, names, elements));
  }
  return {
    roots: [
      {
        id: "source:0",
        label:
          n > maxAtoms ? `Atoms (${n}, showing ${maxAtoms})` : `Atoms (${n})`,
        kind: "source",
        // Row 0…n-1: a range says "every atom" in two numbers.
        atomCount: n,
        atomRange: { start: 0, end: n },
        children,
      },
    ],
  };
}

function atomNode(
  i: number,
  names: string[] | undefined,
  elements: string[] | undefined,
): StructureOutlineNode {
  return {
    id: `atom:${i}`,
    label: atomLabel(i, names, elements),
    kind: "atom",
    atomIndices: [i],
    atomCount: 1,
  };
}

function atomLabel(
  i: number,
  names: string[] | undefined,
  elements: string[] | undefined,
): string {
  const el = elements?.[i]?.trim() || "?";
  const nm = names?.[i]?.trim();
  return nm ? `${nm} (${el}) #${i}` : `${el} #${i}`;
}
