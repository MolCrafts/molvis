import { downloadBlob } from "@molcrafts/molvis-core/save-file";
import type {
  Block,
  BondColumns,
  ColumnDescriptor,
} from "@molcrafts/molvis-stage";

/** Fine pointer density (scientific table). */
export const INSPECTOR_ROW_HEIGHT_FINE = 24;
/** Coarse pointer minimum hit target (matches App resizeTargetMinimumSize.coarse). */
export const INSPECTOR_ROW_HEIGHT_COARSE = 44;

/**
 * Single row-height token for both CSS and the virtualizer.
 * Never hard-code a second height beside this helper.
 */
export function resolveInspectorRowHeight(
  isCoarsePointer: boolean = prefersCoarsePointer(),
): number {
  return isCoarsePointer
    ? INSPECTOR_ROW_HEIGHT_COARSE
    : INSPECTOR_ROW_HEIGHT_FINE;
}

export function prefersCoarsePointer(): boolean {
  if (typeof globalThis.matchMedia !== "function") return false;
  try {
    return globalThis.matchMedia("(pointer: coarse)").matches;
  } catch {
    return false;
  }
}

/**
 * Map a pointer Y (relative to the scrollport content) to a row index.
 * `contentY = scrollTop + (clientY - containerTop)`.
 */
export function rowIndexFromContentY(
  contentY: number,
  rowHeight: number,
  rowCount: number,
): number {
  if (rowHeight <= 0 || rowCount <= 0) return -1;
  const index = Math.floor(contentY / rowHeight);
  if (index < 0 || index >= rowCount) return -1;
  return index;
}

// ── Column sorting ────────────────────────────────────────────────

export type SortDirection = 1 | -1;

/** Active sort: which column key and which direction. */
export interface SortSpec {
  key: string;
  dir: SortDirection;
}

/**
 * Header-click cycle for one column: none → ascending → descending → none.
 * Clicking a different column always starts ascending.
 */
export function toggleSort(
  prev: SortSpec | null,
  key: string,
): SortSpec | null {
  if (prev?.key !== key) return { key, dir: 1 };
  if (prev.dir === 1) return { key, dir: -1 };
  return null;
}

/**
 * Numeric-first cell comparator for table sorting: values that parse as
 * finite numbers order numerically (so "10" > "9" and "-26.2" < "-19.5"),
 * everything else falls back to locale string comparison. Missing cells and NaNs
 * always sort last regardless of direction.
 */
export function compareCellValues(
  a: string | number | undefined,
  b: string | number | undefined,
  dir: SortDirection,
): number {
  if (a === undefined || Number.isNaN(a)) {
    return b === undefined || Number.isNaN(b) ? 0 : 1;
  }
  if (b === undefined || Number.isNaN(b)) return -1;
  if (typeof a === "number" && typeof b === "number") {
    return a === b ? 0 : dir * (a - b);
  }
  const na = Number.parseFloat(String(a));
  const nb = Number.parseFloat(String(b));
  return (
    dir *
    (Number.isFinite(na) && Number.isFinite(nb)
      ? na - nb
      : String(a).localeCompare(String(b)))
  );
}

// ── Virtual-data index helpers (lazy tables) ──────────────────────
//
// The inspector never materializes all rows: it works on index arrays and
// extracts only the visible window. These helpers stay O(N) over plain
// numbers — no per-row objects — so 20k+ atoms stay interactive.

/** Row indices `0..count` that pass `keep`, as a compact typed array. */
export function filterIndices(
  count: number,
  keep: (index: number) => boolean,
): Uint32Array {
  const out = new Uint32Array(count);
  let n = 0;
  for (let i = 0; i < count; i++) {
    if (keep(i)) out[n++] = i;
  }
  return out.subarray(0, n);
}

/**
 * Stable argsort: returns a NEW index array ordering `base` (or the identity
 * `0..count` when base is null) by `compare` over row indices. Ties keep the
 * base order via the index fallback the caller bakes into `compare`.
 */
export function sortIndices(
  base: Uint32Array | null,
  count: number,
  compare: (a: number, b: number) => number,
): Uint32Array {
  const out = base ? base.slice() : new Uint32Array(count);
  if (!base) {
    for (let i = 0; i < count; i++) out[i] = i;
  }
  out.sort(compare);
  return out;
}

function csvField(value: string): string {
  return /[,"\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** Export the full display index, including rows outside the virtual window. */
export function downloadInspectorTable(
  table:
    | {
        atoms: Pick<Block, "nRows" | "copy">;
        columns: readonly ColumnDescriptor[];
      }
    | { bonds: BondColumns },
  indices: Uint32Array | null,
  download = downloadBlob,
): void {
  const lines: string[] = [];
  if ("atoms" in table) {
    const { atoms, columns } = table;
    lines.push(
      ["index", ...columns.map(({ name }) => csvField(name))].join(","),
    );
    const count = indices?.length ?? atoms.nRows;
    // Formatted cells round floats, and numeric sort keys coerce u64 IDs to doubles.
    const data = count ? columns.map(({ name }) => atoms.copy(name)) : [];
    for (let v = 0; v < count; v++) {
      const row = indices?.[v] ?? v;
      const cells = [String(row)];
      for (const column of data) {
        const value = "length" in column ? column[row] : "—";
        cells.push(typeof value === "string" ? csvField(value) : String(value));
      }
      lines.push(cells.join(","));
    }
  } else {
    const { bonds } = table;
    lines.push("index,i,j,order");
    const count = indices?.length ?? bonds.count;
    for (let v = 0; v < count; v++) {
      const row = indices?.[v] ?? v;
      lines.push(
        [row, bonds.i[row], bonds.j[row], bonds.order?.[row] ?? 1].join(","),
      );
    }
  }
  download(
    new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8" }),
    "atoms" in table ? "atoms.csv" : "bonds.csv",
  );
}
