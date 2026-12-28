/**
 * Secondary-structure assignment for cartoon / ribbon — **policy aligned
 * with Mol\*** (`mol-model-props/computed/secondary-structure.ts`).
 *
 * ## Mol\* `auto` (default)
 *
 * 1. **Model SS** — what the file states, which molrs reads as the atoms'
 *    `secondary_structure` ({@link Residue.stated}):
 *    - PDB `HELIX` / `SHEET`
 *    - mmCIF `struct_conf` / `struct_sheet_range`
 * 2. Else **DSSP** (molrs `dssp`) for atomic models with backbone N/C/O.
 * 3. Else **Zhang–Skolnick** (molrs `zhangSkolnick`) from CA distances.
 *
 * A run of rows sharing `chainId` is one segment: structure never spans two.
 */
import { dssp, zhangSkolnick } from "@molcrafts/molvis-core/molrs";
import type { BackboneAtom, Residue, SecondaryStructureType } from "./backbone";

export type SsMethod = "model" | "dssp" | "zhang-skolnick";

/** molrs secondary-structure codes → cartoon profile (G, I helix; B sheet). */
const PROFILE: readonly SecondaryStructureType[] = [
  "coil",
  "helix",
  "helix",
  "helix",
  "sheet",
  "sheet",
  "coil",
];

/** DSSP letter → cartoon profile; any other letter is a coil. */
const PROFILE_OF_LETTER: Readonly<Record<string, SecondaryStructureType>> = {
  H: "helix",
  G: "helix",
  I: "helix",
  E: "sheet",
  B: "sheet",
};

/**
 * Mol\* `auto` for a residue list that already has CA positions. Rows of a
 * file that states secondary structure take it; the others — a second
 * structure in the scene whose file states none — are computed.
 *
 * @returns The method of the computed rows, `"model"` when there are none.
 */
export function assignSecondaryStructureAuto(rows: Residue[]): SsMethod {
  for (const r of rows) {
    if (r.stated !== undefined) r.ss = PROFILE_OF_LETTER[r.stated] ?? "coil";
  }
  if (rows.every((r) => r.stated !== undefined)) return "model";
  const chain = segmentLabels(rows);
  const byDssp = dssp(
    chain,
    positions(rows, (r) => [r.n, r.ca, r.c, r.o]),
  );
  const codes =
    byDssp ??
    zhangSkolnick(
      chain,
      positions(rows, (r) => [r.ca]),
    );
  rows.forEach((r, k) => {
    if (r.stated === undefined) r.ss = PROFILE[codes[k]];
  });
  return byDssp ? "dssp" : "zhang-skolnick";
}

/** One label per row; it changes wherever `chainId` does. */
function segmentLabels(rows: readonly Residue[]): Uint32Array {
  const labels = new Uint32Array(rows.length);
  for (let k = 1; k < rows.length; k++) {
    labels[k] =
      labels[k - 1] + (rows[k].chainId === rows[k - 1].chainId ? 0 : 1);
  }
  return labels;
}

/** The chosen atoms of every row as xyz triples, `NaN` for a missing one. */
function positions(
  rows: readonly Residue[],
  atoms: (r: Residue) => (BackboneAtom | undefined)[],
): Float64Array {
  const xyz: number[] = [];
  for (const r of rows) {
    for (const a of atoms(r)) {
      xyz.push(a?.x ?? Number.NaN, a?.y ?? Number.NaN, a?.z ?? Number.NaN);
    }
  }
  return Float64Array.from(xyz);
}

/** The atoms' chain id behind a ribbon chain id (`A__brk1` → `A`). */
export function baseChainId(chainId: string): string {
  const i = chainId.indexOf("__brk");
  return i >= 0 ? chainId.slice(0, i) : chainId;
}
