/**
 * Nucleic-acid residues for the cartoon: a trace through the sugars, the
 * flat rings of each base, and where the base joins its sugar.
 *
 * A nucleotide is known by its atoms (a `C1'` and a trace atom), not by its
 * residue name, so modified bases (PSU, 5MC, …) are drawn like the others.
 */

export interface Point {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface Nucleotide {
  readonly chainId: string;
  readonly resSeq: number;
  readonly resName: string;
  /** Where the strand passes the residue. */
  readonly trace: Point;
  /** Each complete ring of the base, its atoms in bonded order. */
  readonly rings: readonly (readonly Point[])[];
  /** The ring atom that bonds to the sugar (N9, N1, or C5 of PSU). */
  readonly attach: Point | undefined;
}

/** Trace atoms by preference, as Mol\* picks them. */
const TRACE_ATOMS = ["C4'", "C3'", "C5'", "P"] as const;

/** The six-membered ring every base has, and the five-membered one of a purine. */
const BASE_RINGS = [
  ["N1", "C2", "N3", "C4", "C5", "C6"],
  ["C4", "C5", "N7", "C8", "N9"],
] as const;

/**
 * Squared trace distance (Å²) past which two nucleotides are not bonded.
 * Neighbouring `C4'` atoms are 5.5–7.5 Å apart; with one nucleotide missing
 * between them an A or B helix leaves 11 Å.
 */
const STRAND_BREAK_DIST_SQ = 9 * 9;

/** PDB files before v3 write the sugar's primes as `*`. */
const canonicalName = (name: string) => name.trim().replace("*", "'");

const distanceSq = (a: Point, b: Point) =>
  (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;

/**
 * The nucleotide made of the atoms called `names`, `positionOf(k)` being the
 * position of the k-th; `undefined` when they are not one. Of alternate
 * locations the first is used.
 */
export function nucleotideOf(
  residue: { chainId: string; resSeq: number; resName: string },
  names: readonly string[],
  positionOf: (k: number) => Point,
): Nucleotide | undefined {
  if (!names.some((name) => canonicalName(name) === "C1'")) return undefined;
  const byName = new Map<string, Point>();
  names.forEach((name, k) => {
    const key = canonicalName(name);
    if (!byName.has(key)) byName.set(key, positionOf(k));
  });
  const traceName = TRACE_ATOMS.find((name) => byName.has(name));
  const trace = traceName && byName.get(traceName);
  const sugar = byName.get("C1'");
  if (!trace || !sugar) return undefined;

  const rings = BASE_RINGS.map((ring) =>
    ring.flatMap((name) => byName.get(name) ?? []),
  ).filter((ring, k) => ring.length === BASE_RINGS[k].length);
  const attach = rings
    .flat()
    .reduce<Point | undefined>(
      (best, p) =>
        best && distanceSq(best, sugar) <= distanceSq(p, sugar) ? best : p,
      undefined,
    );
  return {
    chainId: residue.chainId,
    resSeq: residue.resSeq,
    resName: residue.resName,
    trace,
    rings,
    attach,
  };
}

/**
 * Split nucleotides, in file order, into strands: a new one starts at every
 * change of chain and at every gap (missing nucleotides, or a jump across a
 * periodic cell). A lone nucleotide — an ATP, say — is no strand.
 */
export function nucleicStrands(
  nucleotides: readonly Nucleotide[],
): Nucleotide[][] {
  const strands: Nucleotide[][] = [];
  for (const nucleotide of nucleotides) {
    const strand = strands.at(-1);
    const previous = strand?.at(-1);
    if (
      strand &&
      previous?.chainId === nucleotide.chainId &&
      distanceSq(previous.trace, nucleotide.trace) <= STRAND_BREAK_DIST_SQ
    ) {
      strand.push(nucleotide);
    } else {
      strands.push([nucleotide]);
    }
  }
  return strands.filter((strand) => strand.length > 1);
}
