import { toRowIndex } from "@molcrafts/molvis-core";
import { ENDPOINTS } from "@molcrafts/molvis-core/keys";
import {
  type Block,
  Frame,
  readWireFrame,
  writeWireFrame,
} from "@molcrafts/molvis-core/molrs";
import { AtomColumnCarrier } from "../atom_columns";
import { frameWithBox } from "../pipeline/draw_box";
import { BOND_TYPE_SINGLE } from "../utils/bond_order";

/** Keep atom rows in source order. Only relation endpoints change identity. */
export function filterAtoms(
  input: Frame,
  keep: (row: number) => boolean,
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
  if (rows.length === indexMap.length) return input;

  const result = frameWithBox(input, input.box);
  try {
    replaceRows(result, "atoms", atoms, rows);
    for (const name of input.keys()) {
      if (name === "atoms" || name === "grid") continue;
      const block = input.get(name);
      const endpoints = ENDPOINTS.filter((key) => block.has(key));
      if (endpoints.length === 0) continue;
      remapTopology(result, name, block, endpoints, indexMap);
    }
    return result;
  } catch (error) {
    result.free();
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

/** Block.set cannot write complex values or column declarations. Use MolRS's
 * lossless row-major wire data just for that block, never for the grid. */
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
  result: Frame,
  name: string,
  source: Block,
  endpoints: string[],
  indexMap: Int32Array,
): void {
  const count = source.nRows;
  const removed = new Uint8Array(count);
  for (const key of endpoints) {
    const indices = source.view(key);
    // Validate every endpoint, including rows already marked for removal.
    for (let row = 0; row < count; row++) {
      const atom = toRowIndex(indices[row]);
      if (atom >= indexMap.length)
        throw new RangeError(
          `${name}.${key}[${row}]: atom index ${atom} out of range for ${indexMap.length} atoms`,
        );
      if (indexMap[atom] === -1) removed[row] = 1;
    }
  }

  const rows: number[] = [];
  for (let row = 0; row < count; row++) {
    if (!removed[row]) rows.push(row);
  }
  replaceRows(result, name, source, rows);
  if (!rows.length) return;
  const block = result.get(name);
  // Only write through views of the freshly gathered output, one at a time.
  for (const key of endpoints) {
    const column = block.view(key) as BigUint64Array;
    for (let row = 0; row < rows.length; row++)
      column[row] = BigInt(indexMap[toRowIndex(column[row])]);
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
