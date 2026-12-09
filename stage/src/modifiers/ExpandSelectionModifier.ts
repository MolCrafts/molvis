import { toRowIndex } from "@molcrafts/molvis-core";
import type { Frame } from "@molcrafts/molvis-core/molrs";
import { SpatialNeighborQuery } from "../algo/neighbor_list";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { SelectionMask } from "../pipeline/types";

const MODES = ["cutoff", "bonds", "both"] as const;

export type ExpandSelectionMode = (typeof MODES)[number];

/**
 * OVITO-style **Expand Selection**: grow the current selection by
 * 1-hop bond adjacency and/or cutoff neighbors (Å).
 *
 * Result = original selection ∪ expanded neighborhood. Declares
 * {@link ModifierCapability.ConsumesSelection} so the pipeline can
 * bind `selectionScopeId` to an upstream producer.
 */
export class ExpandSelectionModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "expand-selection";
  static readonly NAME = "Expand Selection";

  private _mode: ExpandSelectionMode = "cutoff";
  private _cutoff = 3.0;

  constructor(id = "expand-selection-default") {
    super(
      id,
      ExpandSelectionModifier.NAME,
      new Set([
        ModifierCapability.ConsumesSelection,
        ModifierCapability.ProducesSelection,
      ]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {
      mode: {
        kind: "enum",
        label: "Mode",
        description:
          "Grow by atoms within the cutoff, by bonded neighbours, or both",
        options: MODES,
        default: "cutoff",
      },
      cutoff: {
        kind: "number",
        label: "Cutoff",
        description: "Neighbour distance of the cutoff and both modes",
        default: 3,
        min: 0,
        unit: "Å",
      },
    },
    io: {
      reads: ["atoms.x", "atoms.y", "atoms.z", "bonds.atomi", "bonds.atomj"],
      writes: [],
      produces: ["selection"],
    },
  };

  get mode(): ExpandSelectionMode {
    return this._mode;
  }

  set mode(value: ExpandSelectionMode) {
    this._mode = value;
  }

  /** Neighbor cutoff in angstrom (Å). Used when mode is `cutoff` or `both`. */
  get cutoff(): number {
    return this._cutoff;
  }

  set cutoff(value: number) {
    this._cutoff = value;
  }

  apply(input: Frame, context: PipelineContext): Frame {
    if (!input.has("atoms")) {
      context.currentSelection = SelectionMask.none(0);
      context.outputs.selections.set(this.id, context.currentSelection);
      return input;
    }
    const atoms = input.get("atoms");

    const n = atoms.nRows;
    const base =
      context.currentSelection.size === n
        ? context.currentSelection
        : SelectionMask.none(n);

    const selected = new Set(base.getIndices());
    if (selected.size === 0) {
      const empty = SelectionMask.none(n);
      context.currentSelection = empty;
      context.outputs.selections.set(this.id, empty);
      return input;
    }

    const expanded = new Set(selected);

    if (this._mode === "bonds" || this._mode === "both") {
      expandByBonds(input, n, selected, expanded);
    }
    if (this._mode === "cutoff" || this._mode === "both") {
      expandByCutoff(input, selected, expanded, this._cutoff);
    }

    const mask = SelectionMask.fromIndices(n, [...expanded]);
    context.currentSelection = mask;
    context.outputs.selections.set(this.id, mask);
    return input;
  }
}

function expandByBonds(
  frame: Frame,
  n: number,
  selected: ReadonlySet<number>,
  expanded: Set<number>,
): void {
  const bonds = frame.has("bonds") ? frame.get("bonds") : undefined;
  if (!bonds || bonds.nRows === 0) return;
  const iCol = bonds.view("atomi") as BigUint64Array;
  const jCol = bonds.view("atomj") as BigUint64Array;
  if (!iCol || !jCol) return;

  for (let k = 0; k < iCol.length; k++) {
    const i = toRowIndex(iCol[k]);
    const j = toRowIndex(jCol[k]);
    if (i >= n || j >= n) continue;
    if (selected.has(i)) expanded.add(j);
    if (selected.has(j)) expanded.add(i);
  }
}

function expandByCutoff(
  frame: Frame,
  selected: ReadonlySet<number>,
  expanded: Set<number>,
  cutoff: number,
): void {
  if (!(cutoff > 0)) return;
  const atoms = frame.has("atoms") ? frame.get("atoms") : undefined;
  if (!atoms || atoms.nRows === 0) return;
  // Need coordinates for LinkedCell.
  if (!atoms.has("x") || !atoms.has("y") || !atoms.has("z")) return;

  const nAtoms = atoms.nRows;
  const box = frame.box;
  const hasPeriodicBox = box != null;
  box?.free();
  const query = new SpatialNeighborQuery(cutoff, {
    atomCount: nAtoms,
    algorithmContext: { hasPeriodicBox },
  });
  let neighbors: ReturnType<SpatialNeighborQuery["build"]> | null = null;
  try {
    neighbors = query.build(frame);
    const qi = neighbors.queryPointIndices();
    const pj = neighbors.pointIndices();
    // Copy views — WASM memory may move after free.
    const iArr = new Uint32Array(qi);
    const jArr = new Uint32Array(pj);
    for (let p = 0; p < iArr.length; p++) {
      const i = iArr[p];
      const j = jArr[p];
      if (selected.has(i)) expanded.add(j);
      if (selected.has(j)) expanded.add(i);
    }
  } catch {
    // Missing coords / box / WASM — keep original selection only.
  } finally {
    neighbors?.free();
    query.free();
  }
}
