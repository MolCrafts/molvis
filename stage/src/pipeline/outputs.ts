import type { SurfacePart } from "../algo/surface_mesh";
import type { CoordinationPolyhedron, SelectionMask } from "./types";

/**
 * A global attribute: one value for the whole frame (a count, a mean, a
 * vector), so a run over every frame turns it into a time series.
 */
export type AttributeValue = number | readonly number[];

export interface TableColumn {
  readonly name: string;
  readonly values: Float64Array | Int32Array;
  readonly unit?: string;
}

/** Rows of a per-frame result, column-major; every column has one length. */
export interface DataTable {
  readonly title: string;
  readonly columns: readonly TableColumn[];
}

/**
 * What a pipeline run produces besides its frame. Per-atom properties are
 * columns of the frame's `atoms` block, and grids and volumes are its
 * `grid` block; everything else a step publishes lands here, keyed by the
 * publishing step's id (a named selection also under its name).
 *
 * One container per run: a step that publishes nothing leaves no stale
 * entry, so its consumers go dark on the same pass.
 */
export class PipelineOutputs {
  /** Selection masks, by producer id and by selection name. */
  readonly selections = new Map<string, SelectionMask>();
  /** Per-frame scalars and vectors, as `<step id>.<name>`. */
  readonly attributes = new Map<string, AttributeValue>();
  /** Per-frame tables, by producer id. */
  readonly tables = new Map<string, DataTable>();
  /** Surface triangles, by producer id; its Draw surface paints them. */
  readonly surfaces = new Map<string, SurfacePart[]>();
  /** Coordination polyhedra, by producer id; their companion paints them. */
  readonly polyhedra = new Map<string, readonly CoordinationPolyhedron[]>();
}

/** The keyed channels of {@link PipelineOutputs}, for code that walks them all. */
export const OUTPUT_CHANNELS = [
  "selections",
  "attributes",
  "tables",
  "surfaces",
  "polyhedra",
] as const;

export type OutputChannel = (typeof OUTPUT_CHANNELS)[number];
