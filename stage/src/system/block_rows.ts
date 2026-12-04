import { toDomainUint } from "@molcrafts/molvis-core";
import type { Block } from "@molcrafts/molvis-core/molrs";
import { DType } from "../utils/dtype";

/**
 * Copy the rows at `indices` out of `source` into `target`, column by column.
 *
 * Dispatches on each column's own dtype, so every column the source carries —
 * `charge`, `mol_id`, a force vector, anything — comes along. Row indices that
 * fall outside the block are skipped.
 */
export function gatherRows(
  source: Block,
  target: Block,
  indices: number[],
): void {
  const nrows = source.nRows;
  const rows = indices.filter(
    (i) => Number.isInteger(i) && i >= 0 && i < nrows,
  );

  for (const rawKey of source.keys()) {
    const key = String(rawKey);
    switch (source.dtype(key)) {
      case DType.Float: {
        const column = source.view(key) as Float64Array;
        target.set(
          key,
          Float64Array.from(rows, (i) => column[i]),
        );
        break;
      }
      case DType.Int: {
        const column = source.view(key) as Int32Array;
        target.set(
          key,
          Int32Array.from(rows, (i) => column[i]),
        );
        break;
      }
      case DType.Uint: {
        const column = source.view(key) as BigUint64Array;
        target.set(key, toDomainUint(rows.map((i) => column[i])));
        break;
      }
      case DType.String: {
        const column = source.copy(key) as string[];
        target.set(
          key,
          rows.map((i) => String(column[i])),
        );
        break;
      }
      // Any other dtype has no molrs-wasm accessor pair; leaving the column
      // out is better than inventing values for it.
    }
  }
}
