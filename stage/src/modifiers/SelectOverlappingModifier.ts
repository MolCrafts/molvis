/**
 * OVITO-style **Select overlapping**: select atoms that have at least
 * one neighbor within `cutoff` (Å).
 */

import type { Frame } from "@molcrafts/molvis-core/molrs";
import { SpatialNeighborQuery } from "../algo/neighbor_list";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { SelectionMask } from "../pipeline/types";

export class SelectOverlappingModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "select-overlapping";
  static readonly NAME = "Select overlapping";

  private _cutoff = 0.5;

  constructor(id = "select-overlapping-default") {
    super(
      id,
      SelectOverlappingModifier.NAME,
      new Set([ModifierCapability.ProducesSelection]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {
      cutoff: {
        kind: "number",
        label: "Cutoff",
        description: "Atoms with a neighbour closer than this are selected",
        default: 0.5,
        min: 0,
        minExclusive: true,
        unit: "Å",
      },
    },
    io: {
      reads: ["atoms.x", "atoms.y", "atoms.z"],
      writes: [],
      produces: ["selection"],
    },
  };

  get cutoff(): number {
    return this._cutoff;
  }
  set cutoff(value: number) {
    this._cutoff = value;
  }

  /** Lenient: a cutoff below 1e-6 Å is raised to it. */
  setCutoff(v: number): void {
    this._cutoff = Math.max(1e-6, v);
  }

  apply(input: Frame, context: PipelineContext): Frame {
    if (!input.has("atoms")) {
      context.currentSelection = SelectionMask.none(0);
      return input;
    }
    const atoms = input.get("atoms");
    const n = atoms.nRows;
    if (n === 0) {
      context.currentSelection = SelectionMask.none(0);
      return input;
    }

    const hit = new Uint8Array(n);
    const query = new SpatialNeighborQuery(this._cutoff);
    let neighbors: ReturnType<SpatialNeighborQuery["build"]> | null = null;
    try {
      neighbors = query.build(input);
      const qi = new Uint32Array(neighbors.queryPointIndices());
      const pj = new Uint32Array(neighbors.pointIndices());
      for (let p = 0; p < qi.length; p++) {
        hit[qi[p]] = 1;
        hit[pj[p]] = 1;
      }
    } catch {
      // no coords / wasm — empty selection
    } finally {
      neighbors?.free();
      query.free();
    }

    const indices: number[] = [];
    for (let i = 0; i < n; i++) {
      if (hit[i]) indices.push(i);
    }
    const mask = SelectionMask.fromIndices(n, indices);
    context.currentSelection = mask;
    context.outputs.selections.set(this.id, mask);
    return input;
  }
}
