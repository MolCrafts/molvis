import { toDomainUint, toRowIndex } from "@molcrafts/molvis-core";
import type { Block } from "@molcrafts/molvis-core/molrs";
import { DType } from "../utils/dtype";

/**
 * Atom identity: the molrs canonical `id` column when the atoms carry one,
 * else the atom's row. Row-dropping steps (Hide, Delete) write the `id` a
 * kept atom had, and a canvas commit writes one for every atom, so an
 * identity names the same atom across filters, edits and frames while rows
 * shift under it.
 */

/** Each `id` to its row; null when the atoms carry no `id` column. */
export function idColumnRowMap(atoms: Block): Map<number, number> | null {
  // molrs pins the canonical "id" column to domain uint / u64
  // (Block::insert refuses any other dtype under that key).
  if (!atoms.has("id") || atoms.dtype("id") !== DType.Uint) return null;
  const ids = atoms.copy("id") as BigUint64Array;
  const map = new Map<number, number>();
  for (let row = 0; row < ids.length; row++) map.set(toRowIndex(ids[row]), row);
  return map;
}

/** Every row's identity, in row order. */
export function atomIdentities(atoms: Block): number[] {
  if (atoms.has("id") && atoms.dtype("id") === DType.Uint) {
    return Array.from(atoms.copy("id") as BigUint64Array, toRowIndex);
  }
  return Array.from({ length: atoms.nRows }, (_, row) => row);
}

/** Rows of the atoms with these identities; identities not present drop. */
export function rowsOfIdentities(
  atoms: Block,
  identities: Iterable<number>,
): number[] {
  const byId = idColumnRowMap(atoms);
  const rows: number[] = [];
  for (const identity of identities) {
    const row = byId
      ? byId.get(identity)
      : identity < atoms.nRows
        ? identity
        : undefined;
    if (row !== undefined) rows.push(row);
  }
  return rows;
}

/**
 * The `id` column a block built from `atoms`' `keptRows` carries: theirs
 * when `atoms` has one, else the kept rows themselves.
 */
export function keptIdentities(
  atoms: Block,
  keptRows: readonly number[],
): BigUint64Array {
  const identities = atomIdentities(atoms);
  return toDomainUint(keptRows.map((row) => identities[row]));
}
