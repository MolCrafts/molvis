/**
 * Per-element-pair bond search — VESTA's "Search A2 bonded to A1".
 *
 * A spec bonds every A1–A2 atom pair whose distance lies in `[min, max]` Å
 * (VESTA manual §8.1). With `polyhedra`, every A1 atom is also the centre of
 * a coordination polyhedron whose vertices are its A2 partners.
 */

import { normalizeElement, PeriodicTable } from "../system/elements";

export interface BondPairSpec {
  /** Element of one partner; with {@link polyhedra}, the polyhedron centre. */
  readonly a1: string;
  /** Element of the other partner; with {@link polyhedra}, the ligands. */
  readonly a2: string;
  /** Shortest bond length in Å (inclusive). */
  readonly min: number;
  /** Longest bond length in Å (inclusive). */
  readonly max: number;
  /** Draw a coordination polyhedron around every A1 atom. */
  readonly polyhedra: boolean;
}

/** Specs read from untrusted input, with the entries that were refused. */
export interface ParsedBondPairSpecs {
  specs: BondPairSpec[];
  /** One human-readable reason per refused entry. */
  rejected: string[];
}

/**
 * Read pair specs from a saved project, an RPC patch, or a panel. Element
 * symbols are normalised (`"zr"` → `"Zr"`); `polyhedra` defaults to false.
 * An entry with an unknown element or a window that is not
 * `0 ≤ min ≤ max`, `max > 0` is refused and reported, never guessed at.
 */
export function parseBondPairSpecs(value: unknown): ParsedBondPairSpecs {
  const specs: BondPairSpec[] = [];
  const rejected: string[] = [];
  if (!Array.isArray(value)) {
    return { specs, rejected: ["pairs must be a list of {a1, a2, min, max}"] };
  }
  value.forEach((raw, index) => {
    const reason = refusal(raw);
    if (reason) {
      rejected.push(`pairs[${index}]: ${reason}`);
      return;
    }
    const entry = raw as Record<string, unknown>;
    specs.push({
      a1: normalizeElement(entry.a1 as string),
      a2: normalizeElement(entry.a2 as string),
      min: entry.min === undefined ? 0 : (entry.min as number),
      max: entry.max as number,
      polyhedra: entry.polyhedra === true,
    });
  });
  return { specs, rejected };
}

function refusal(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return "expected an object {a1, a2, min, max, polyhedra}";
  }
  const entry = raw as Record<string, unknown>;
  for (const key of ["a1", "a2"] as const) {
    const symbol = entry[key];
    if (
      typeof symbol !== "string" ||
      !PeriodicTable[normalizeElement(symbol)]
    ) {
      return `${key} must be an element symbol, got ${JSON.stringify(symbol)}`;
    }
  }
  const min = entry.min === undefined ? 0 : entry.min;
  const max = entry.max;
  if (typeof min !== "number" || !Number.isFinite(min) || min < 0) {
    return `min must be a length ≥ 0 Å, got ${JSON.stringify(entry.min)}`;
  }
  if (typeof max !== "number" || !Number.isFinite(max) || max <= 0) {
    return `max must be a length > 0 Å, got ${JSON.stringify(max)}`;
  }
  if (min > max) return `min (${min} Å) exceeds max (${max} Å)`;
  if (entry.polyhedra !== undefined && typeof entry.polyhedra !== "boolean") {
    return `polyhedra must be true or false, got ${JSON.stringify(entry.polyhedra)}`;
  }
  return null;
}

/**
 * Lookup over a spec list: which spec (if any) bonds a pair of elements at a
 * distance. Specs are symmetric in A1/A2 for bonding; the first matching spec
 * wins.
 */
export class BondPairTable {
  /** Longest `max` of any spec — the neighbour search radius. */
  readonly maxLength: number;
  private readonly byPair = new Map<string, BondPairSpec[]>();

  constructor(specs: readonly BondPairSpec[]) {
    let maxLength = 0;
    for (const spec of specs) {
      maxLength = Math.max(maxLength, spec.max);
      for (const key of new Set([
        pairKey(spec.a1, spec.a2),
        pairKey(spec.a2, spec.a1),
      ])) {
        const list = this.byPair.get(key) ?? [];
        list.push(spec);
        this.byPair.set(key, list);
      }
    }
    this.maxLength = maxLength;
  }

  /** The spec bonding elements `e1`, `e2` at distance `d` Å, or `null`. */
  match(e1: string, e2: string, d: number): BondPairSpec | null {
    const candidates = this.byPair.get(pairKey(e1, e2));
    if (!candidates) return null;
    for (const spec of candidates) {
      if (d >= spec.min && d <= spec.max) return spec;
    }
    return null;
  }
}

function pairKey(e1: string, e2: string): string {
  return `${e1}\u0000${e2}`;
}
