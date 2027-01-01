import { toRowIndex } from "@molcrafts/molvis-core";
import { ENDPOINTS } from "@molcrafts/molvis-core/keys";
import {
  type Block,
  Frame,
  readWireFrame,
  writeWireFrame,
} from "@molcrafts/molvis-core/molrs";
import { AtomColumnCarrier } from "../atom_columns";
import { keptIdentities } from "../pipeline/atom_identity";
import { frameWithBox } from "../pipeline/draw_box";
import { SelectionMask } from "../pipeline/types";
import { BOND_TYPE_SINGLE } from "../utils/bond_order";

/**
 * Keep atom rows in source order, with the identity (`id`) they had. Only
 * relation endpoints are renumbered; `selections` is carried onto the kept
 * rows for the steps that follow.
 */
export function filterAtoms(
  input: Frame,
  keep: (row: number) => boolean,
  selections?: Map<string, SelectionMask>,
): Frame {
  if (!input.has("atoms")) return input;
  const atoms = input.get("atoms");
  const indexMap = new Int32Array(atoms.nRows);
  const rows: number[] = [];
  for (let row = 0; row < indexMap.length; row++) {
    if (keep(row)) {
      indexMap[row] = rows.length;
      rows.push(row);
    } else {
      indexMap[row] = -1;
    }
  }
  // An unchanged frame still needs its topology checked, but no copy.
  const changed = rows.length !== indexMap.length;
  const result = changed ? frameWithBox(input, input.box) : undefined;
  try {
    if (result) {
      replaceRows(result, "atoms", atoms, rows);
      // Without an `id` column the kept atoms' identity is their old row:
      // write it, or every atom past a dropped one would take another's.
      if (rows.length > 0 && !atoms.has("id"))
        result.get("atoms").set("id", keptIdentities(atoms, rows));
    }
    for (const name of input.keys()) {
      if (name === "atoms" || name === "grid") continue;
      const block = input.get(name);
      const endpoints = block.keys().filter((key) => {
        const target = block.target(key);
        return target === undefined
          ? ENDPOINTS.some((endpoint) => endpoint === key)
          : target === "atoms" || target === "/frame/atoms";
      });
      if (endpoints.length === 0) continue;
      remapTopology(result, name, block, endpoints, indexMap);
    }
    if (changed && selections)
      SelectionMask.remapAll(selections, indexMap, rows.length);
    return result ?? input;
  } catch (error) {
    result?.free();
    throw error;
  }
}

function replaceRows(
  result: Frame,
  name: string,
  source: Block,
  rows: number[],
): void {
  if (rows.length === 0) {
    result.delBlock(name);
    return;
  }
  const needsWire = source.keys().some((key) => {
    const dtype = source.dtype(key);
    return (
      dtype === "c64" ||
      dtype === "c128" ||
      (dtype === "bool" && source.shape(key).includes(0)) ||
      source.validity(key) !== undefined ||
      source.precision(key) !== undefined ||
      source.target(key) !== undefined
    );
  });
  if (needsWire) {
    replaceWireRows(result, name, source, rows);
  } else {
    new AtomColumnCarrier(source).copyInto(
      result.createBlock(name),
      rows.length,
      (row) => rows[row],
    );
  }
}

/** Block.set cannot write complex values, empty booleans or declarations.
 * Use MolRS's lossless row-major wire data just for that block. */
function replaceWireRows(
  result: Frame,
  name: string,
  source: Block,
  rows: number[],
): void {
  const single = new Frame();
  let bytes: Uint8Array;
  try {
    single.set(name, source);
    bytes = writeWireFrame(single, "json");
  } finally {
    single.free();
  }
  const wire = JSON.parse(new TextDecoder().decode(bytes));
  const block: {
    shape: number[];
    columns: Record<string, { shape: number[]; data: (number | string)[] }>;
    validity?: Record<string, boolean[]>;
  } = wire.blocks[name];
  block.shape = [rows.length];
  for (const column of Object.values(block.columns)) {
    // Rows are in ascending order, so we can compact the raw bytes (or
    // string entries) in place without overwriting an unread row.
    const width = column.data.length / source.nRows;
    for (let i = 0; i < rows.length; i++)
      column.data.copyWithin(i * width, rows[i] * width, (rows[i] + 1) * width);
    column.data.length = rows.length * width;
    column.shape[0] = rows.length;
  }
  if (block.validity) {
    for (const [key, mask] of Object.entries(block.validity))
      block.validity[key] = rows.map((row) => mask[row]);
  }
  const filtered = readWireFrame(JSON.stringify(wire), "json");
  try {
    result.set(name, filtered.get(name));
  } finally {
    filtered.free();
  }
}

function remapTopology(
  result: Frame | undefined,
  name: string,
  source: Block,
  endpoints: string[],
  indexMap: Int32Array,
): void {
  const count = source.nRows;
  if (count === 0) return;
  const removed = result && new Uint8Array(count);
  for (const key of endpoints) {
    const validity = source.validity(key);
    const indices = source.view(key);
    const width = indices.length / count;
    // Validate every present endpoint, even on rows marked for removal.
    for (let i = 0; i < indices.length; i++) {
      const row = Math.floor(i / width);
      if (validity?.[row] === 0) continue;
      const atom = toRowIndex(indices[i]);
      if (atom >= indexMap.length)
        throw new RangeError(
          `${name}.${key}[${row}]: atom index ${atom} out of range for ${indexMap.length} atoms`,
        );
      if (removed && indexMap[atom] === -1) removed[row] = 1;
    }
  }
  if (!result || !removed) return;

  const rows: number[] = [];
  for (let row = 0; row < count; row++) {
    if (!removed[row]) rows.push(row);
  }
  replaceRows(result, name, source, rows);
  if (!rows.length) return;
  const block = result.get(name);
  // Only write through views of the freshly gathered output, one at a time.
  for (const key of endpoints) {
    const validity = block.validity(key);
    const column = block.view(key);
    const width = column.length / rows.length;
    for (let i = 0; i < column.length; i++) {
      if (validity?.[Math.floor(i / width)] === 0) continue;
      const mapped = indexMap[toRowIndex(column[i])];
      column[i] = typeof column[i] === "bigint" ? BigInt(mapped) : mapped;
    }
  }

  // Preserve the single-bond defaults for input with endpoints only.
  if (name === "bonds") {
    if (!block.has("bond_type"))
      block.set(
        "bond_type",
        new BigUint64Array(rows.length).fill(BigInt(BOND_TYPE_SINGLE)),
      );
    if (!block.has("bond_number"))
      block.set("bond_number", block.copy("bond_type"));
  }
}
