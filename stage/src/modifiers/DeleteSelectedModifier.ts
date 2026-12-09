import { toRowIndex } from "@molcrafts/molvis-core";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { keptIdentities } from "../pipeline/atom_identity";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { remapBondSubset } from "../utils/bond_order";
import { DType } from "../utils/dtype";

/**
 * Modifier that removes atoms based on the current pipeline selection.
 * Reads selection from context.currentSelection (set by a preceding SelectModifier).
 * Performs actual removal (filtering) and remaps bond indices after atom removal.
 */
export class DeleteSelectedModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "delete-selected";
  constructor(id = "delete-selected-default") {
    super(
      id,
      "Delete Selected",
      new Set([
        ModifierCapability.ConsumesSelection,
        ModifierCapability.TransformsData,
      ]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {},
    io: { reads: [], writes: ["atoms", "bonds", "atoms.id"], produces: [] },
  };

  apply(input: Frame, context: PipelineContext): Frame {
    const selection = context.currentSelection;
    const deletedIndices = new Set(selection.getIndices());
    if (deletedIndices.size === 0) return input;

    if (!input.has("atoms")) return input;
    const atoms = input.get("atoms");

    const nrows = atoms.nRows;
    let needFilter = false;
    for (let i = 0; i < nrows; i++) {
      if (deletedIndices.has(i)) {
        needFilter = true;
        break;
      }
    }
    if (!needFilter) return input;

    // Build index map: old -> new (-1 = deleted)
    const indexMap = new Int32Array(nrows);
    let newCount = 0;
    for (let i = 0; i < nrows; i++) {
      if (deletedIndices.has(i)) {
        indexMap[i] = -1;
      } else {
        indexMap[i] = newCount++;
      }
    }

    if (newCount === 0) return new Frame();

    // Filter atoms — handle all column dtypes
    const newAtoms = new Block();
    for (const key of atoms.keys()) {
      const dtype = atoms.dtype(key);
      if (dtype === DType.String) {
        const src = atoms.copy(key) as string[];
        if (src) {
          const dst: string[] = [];
          for (let i = 0; i < nrows; i++) {
            if (indexMap[i] !== -1) dst.push(src[i]);
          }
          newAtoms.set(key, dst);
        }
      } else if (dtype === DType.Float) {
        const src = atoms.view(key) as Float64Array;
        if (src) {
          const dst = new Float64Array(newCount);
          let ptr = 0;
          for (let i = 0; i < nrows; i++) {
            if (indexMap[i] !== -1) dst[ptr++] = src[i];
          }
          newAtoms.set(key, dst);
        }
      } else if (dtype === DType.Uint) {
        const src = atoms.view(key) as BigUint64Array;
        if (src) {
          const dst = new BigUint64Array(newCount);
          let ptr = 0;
          for (let i = 0; i < nrows; i++) {
            if (indexMap[i] !== -1) dst[ptr++] = src[i];
          }
          newAtoms.set(key, dst);
        }
      } else if (dtype === DType.Int) {
        const src = atoms.view(key) as Int32Array;
        if (src) {
          const dst = new Int32Array(newCount);
          let ptr = 0;
          for (let i = 0; i < nrows; i++) {
            if (indexMap[i] !== -1) dst[ptr++] = src[i];
          }
          newAtoms.set(key, dst);
        }
      }
    }

    // Filter bonds
    const bonds = input.has("bonds") ? input.get("bonds") : undefined;
    let newBonds: Block | undefined;

    if (bonds) {
      const iCol = bonds.view("atomi") as BigUint64Array;
      const jCol = bonds.view("atomj") as BigUint64Array;

      if (iCol && jCol) {
        const bondCount = bonds.nRows;
        const validBonds: number[] = [];

        for (let b = 0; b < bondCount; b++) {
          if (
            indexMap[toRowIndex(iCol[b])] !== -1 &&
            indexMap[toRowIndex(jCol[b])] !== -1
          ) {
            validBonds.push(b);
          }
        }

        newBonds = remapBondSubset(bonds, validBonds, indexMap, Block);
      }
    }

    const result = new Frame();
    // Without an `id` column the kept atoms' identity is their old row:
    // write it, or every atom past a dropped one would take another's.
    if (!atoms.has("id")) {
      const kept: number[] = [];
      for (let i = 0; i < nrows; i++) if (indexMap[i] !== -1) kept.push(i);
      newAtoms.set("id", keptIdentities(atoms, kept));
    }
    result.set("atoms", newAtoms);
    if (newBonds) result.set("bonds", newBonds);

    const box = input.box;
    if (box) result.box = box;

    return result;
  }
}
