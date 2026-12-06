import { type Frame, Selection } from "@molcrafts/molvis-core/molrs";

/**
 * Selection mask representing a subset of atoms/bonds.
 * Implemented as a boolean array where true = selected.
 */
export class SelectionMask {
  private mask: Uint8Array;

  constructor(size: number, initialValue = false) {
    this.mask = new Uint8Array(size);
    if (initialValue) this.mask.fill(1);
  }

  /**
   * Create a mask with all atoms selected.
   */
  static all(size: number): SelectionMask {
    return new SelectionMask(size, true);
  }

  /**
   * Create a mask with no atoms selected.
   */
  static none(size: number): SelectionMask {
    return new SelectionMask(size, false);
  }

  /**
   * Create a mask from an array of indices.
   */
  static fromIndices(size: number, indices: number[]): SelectionMask {
    const mask = new SelectionMask(size, false);
    for (const idx of indices) {
      if (idx >= 0 && idx < size) {
        mask.mask[idx] = 1;
      }
    }
    return mask;
  }

  /**
   * Create a mask from one 0/1 flag per entry (nonzero = selected), as a
   * molrs selection returns it. The flags are copied.
   */
  /**
   * The atoms of `frame` that `expression` (molrs selection language)
   * selects; `named` supplies the masks `$name` refers to.
   *
   * @throws molrs' `SelectError` (naming the expression and the offending
   * range) when it does not parse or cannot be evaluated on `frame`.
   */
  static byExpression(
    frame: Frame,
    expression: string,
    named: ReadonlyMap<string, SelectionMask> = new Map(),
  ): SelectionMask {
    const flags: Record<string, Uint8Array> = {};
    for (const [name, mask] of named) flags[name] = mask.flags();
    const selection = new Selection(expression);
    try {
      return SelectionMask.fromFlags(selection.mask(frame, flags));
    } finally {
      selection.free();
    }
  }

  static fromFlags(flags: Uint8Array): SelectionMask {
    const mask = new SelectionMask(flags.length, false);
    for (let i = 0; i < flags.length; i++) {
      mask.mask[i] = flags[i] === 0 ? 0 : 1;
    }
    return mask;
  }

  /**
   * A copy of the mask as one 0/1 flag per entry (a molrs `$name` mask).
   */
  flags(): Uint8Array {
    return this.mask.slice();
  }

  /**
   * Get the size of the mask.
   */
  get size(): number {
    return this.mask.length;
  }

  /**
   * Check if an index is selected.
   */
  isSelected(index: number): boolean {
    return this.mask[index] === 1;
  }

  /**
   * Return a new mask with the given index set to the specified state.
   */
  withSelected(index: number, selected: boolean): SelectionMask {
    const result = this.clone();
    if (index >= 0 && index < result.mask.length) {
      result.mask[index] = selected ? 1 : 0;
    }
    return result;
  }

  /**
   * Get count of selected atoms.
   */
  count(): number {
    let n = 0;
    for (let i = 0; i < this.mask.length; i++) n += this.mask[i];
    return n;
  }

  /**
   * Get array of selected indices.
   */
  getIndices(): number[] {
    const indices: number[] = [];
    for (let i = 0; i < this.mask.length; i++) {
      if (this.mask[i] === 1) {
        indices.push(i);
      }
    }
    return indices;
  }

  /**
   * Clone this mask.
   */
  clone(): SelectionMask {
    const cloned = new SelectionMask(this.mask.length);
    cloned.mask = new Uint8Array(this.mask);
    return cloned;
  }

  /**
   * Union with another mask (OR operation).
   */
  union(other: SelectionMask): SelectionMask {
    const size = Math.max(this.size, other.size);
    const result = new SelectionMask(size);
    for (let i = 0; i < size; i++) {
      result.mask[i] = this.isSelected(i) || other.isSelected(i) ? 1 : 0;
    }
    return result;
  }

  /**
   * Intersection with another mask (AND operation).
   */
  intersection(other: SelectionMask): SelectionMask {
    const size = Math.min(this.size, other.size);
    const result = new SelectionMask(size);
    for (let i = 0; i < size; i++) {
      result.mask[i] = this.isSelected(i) && other.isSelected(i) ? 1 : 0;
    }
    return result;
  }

  /**
   * Invert the mask (NOT operation).
   */
  invert(): SelectionMask {
    const result = new SelectionMask(this.size);
    for (let i = 0; i < this.size; i++) {
      result.mask[i] = this.mask[i] === 1 ? 0 : 1;
    }
    return result;
  }

  /**
   * Check if all atoms are selected.
   */
  isAll(): boolean {
    for (let i = 0; i < this.mask.length; i++) {
      if (this.mask[i] !== 1) return false;
    }
    return true;
  }

  /**
   * Check if no atoms are selected.
   */
  isEmpty(): boolean {
    for (let i = 0; i < this.mask.length; i++) {
      if (this.mask[i] !== 0) return false;
    }
    return true;
  }
}

import type { SurfacePart } from "../algo/surface_mesh";
import type { MolecularObject } from "../scene/molecular_object";

/** A coordination polyhedron a producer publishes in {@link PipelineContext.polyhedra}. */
export interface CoordinationPolyhedron {
  /** Atom row of the centre. */
  center: number;
  /** Element symbol of the centre. */
  element: string;
  /** Vertex (ligand) positions in Å, xyz triples, unwrapped around the centre. */
  vertices: Float64Array;
  /** Faces: index triples into {@link vertices}, wound outward. */
  triangles: Uint32Array;
  /** Edges: index pairs into {@link vertices}, face diagonals left out. */
  edges: Uint32Array;
}

/**
 * What kind of frame change triggered this pipeline run. Threaded into
 * {@link PipelineContext} so draw modifiers can pick a fast path
 * (position-only buffer update) vs. full rebuild.
 *
 * - `"position"`: same topology, only coordinates moved (trajectory step).
 *   Draw modifiers patch GPU buffers in place.
 * - `"full"`: anything else (first load, topology change, modifier toggle,
 *   pipeline edit) → full rebuild of meshes and buffers.
 */
export type FrameChangeKind = "position" | "full";

/**
 * Pipeline execution context that flows through modifiers.
 */
export interface PipelineContext {
  /**
   * Named selections available for reference.
   */
  selectionSet: Map<string, SelectionMask>;

  /**
   * The current active selection used implicitly by selection-consuming modifiers.
   */
  currentSelection: SelectionMask;

  /**
   * Logical bond IDs selected by the current pipeline run.
   * Set by selection modifiers that carry bond info (e.g., SelectModifier).
   * Read by the COMPUTED sync handler to update SelectionManager.
   */
  selectedBondIds: number[];

  /**
   * When true, the pipeline selection should not trigger visual highlighting.
   * Set by SelectModifier when its highlight property is false.
   */
  suppressHighlight: boolean;

  /**
   * Callbacks to run AFTER rendering + highlighting.
   * Modifiers push GPU buffer patches here during apply().
   */
  postRenderEffects: Array<() => void>;

  /**
   * Cache of selection masks keyed by modifier ID.
   * Selection-producing modifiers store their output here so that
   * selection-consuming modifiers can look up a scoped selection by ID.
   */
  selectionCache: Map<string, SelectionMask>;

  /**
   * Surface geometry published this run, keyed by the producing modifier's
   * id. `ProducesGeometry` modifiers write; their paired draw modifier reads.
   *
   * It lives on the context rather than on the frame because a triangle mesh
   * is view geometry, not molecular data — round-tripping megabytes through
   * WASM to reach a renderer that runs in JS would buy nothing. The context
   * is rebuilt every run, which also makes the channel self-clearing: a
   * disabled producer publishes nothing and its draw goes dark on the same
   * pass.
   */
  surfaces: Map<string, SurfacePart[]>;

  /**
   * Coordination polyhedra published this run, keyed by the producing
   * modifier's id (`Create bonds` with polyhedra pair specs). The producer's
   * `Coordination polyhedra` companion paints them. Same lifetime as
   * {@link surfaces}: rebuilt every run, so a producer that publishes
   * nothing leaves its companion dark.
   */
  polyhedra: Map<string, readonly CoordinationPolyhedron[]>;

  /**
   * Frame index in trajectory (if applicable).
   */
  frameIndex?: number;

  /**
   * The object whose pipeline is running: its layers (`artist`), playhead
   * (`system`) and the shared scene services.
   */
  readonly object: MolecularObject;

  /**
   * What kind of frame change triggered this pipeline run.
   * Draw modifiers consult this to pick a fast path vs. full rebuild.
   */
  readonly changeKind: FrameChangeKind;
}

/**
 * Create a default pipeline context for a frame.
 */
export function createDefaultContext(
  frame: Frame,
  object: MolecularObject,
  frameIndex?: number,
  changeKind: FrameChangeKind = "full",
): PipelineContext {
  const atomsBlock = frame.has("atoms") ? frame.get("atoms") : undefined;
  const atomCount = atomsBlock?.nRows ?? 0;
  return {
    selectionSet: new Map(),
    currentSelection: SelectionMask.all(atomCount),
    selectedBondIds: [],
    suppressHighlight: false,
    postRenderEffects: [],
    selectionCache: new Map(),
    surfaces: new Map(),
    polyhedra: new Map(),
    frameIndex,
    object,
    changeKind,
  };
}

/**
 * Push a new selection scope (for WithSelection blocks).
 */
export function pushSelectionScope(
  context: PipelineContext,
  newSelection: SelectionMask,
): PipelineContext {
  return {
    ...context,
    currentSelection: newSelection,
  };
}

/**
 * Validation result from modifier.validate().
 */
export interface ValidationResult {
  valid: boolean;
  errors?: string[];
  warnings?: string[];
}
