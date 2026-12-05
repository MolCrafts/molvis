/**
 * Secondary-structure assignment for cartoon / ribbon — **policy aligned
 * with Mol\*** (`mol-model-props/computed/secondary-structure.ts`).
 *
 * ## Mol\* `auto` (default)
 *
 * 1. **Model SS** — depositor records when present:
 *    - PDB `HELIX` / `SHEET`
 *    - mmCIF `struct_conf` / `struct_sheet_range`
 * 2. Else **DSSP** (molrs `dssp`) for atomic models with backbone N/C/O.
 * 3. Else **Zhang–Skolnick** (molrs `zhangSkolnick`) from CA distances.
 *
 * A run of rows sharing `chainId` is one segment: structure never spans two.
 */
import { dssp, zhangSkolnick } from "@molcrafts/molvis-core/molrs";
import type {
  BackboneAtom,
  Residue,
  SecondaryStructureRange,
  SecondaryStructureType,
} from "./pdb_backbone";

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

/**
 * Mol\* `auto` for a residue list that already has CA positions.
 */
export function assignSecondaryStructureAuto(
  rows: Residue[],
  modelRanges?: readonly SecondaryStructureRange[],
): SsMethod {
  if (modelRanges && modelRanges.length > 0) {
    applySsRanges(rows, modelRanges);
    return "model";
  }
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
    r.ss = PROFILE[codes[k]];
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

/**
 * Apply depositor HELIX/SHEET (Mol\* model SS) onto residue rows.
 */
export function applySsRanges(
  rows: Residue[],
  ranges: readonly SecondaryStructureRange[],
): number {
  if (rows.length === 0 || ranges.length === 0) return 0;

  for (const r of rows) r.ss = "coil";

  const byChain = new Map<string, SecondaryStructureRange[]>();
  for (const range of ranges) {
    if (range.type === "coil") continue;
    const list = byChain.get(range.chainId);
    if (list) list.push(range);
    else byChain.set(range.chainId, [range]);
  }

  let assigned = 0;
  for (const r of rows) {
    const list = byChain.get(baseChainId(r.chainId));
    if (!list) continue;
    let ss: SecondaryStructureType = "coil";
    for (const range of list) {
      if (r.resSeq >= range.startResSeq && r.resSeq <= range.endResSeq) {
        if (range.type === "sheet") {
          ss = "sheet";
          break;
        }
        if (range.type === "helix") ss = "helix";
      }
    }
    r.ss = ss;
    if (ss !== "coil") assigned++;
  }
  return assigned;
}
