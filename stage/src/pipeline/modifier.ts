import type { Frame } from "@molcrafts/molvis-core/molrs";
import type { MolecularObject } from "../scene/molecular_object";
import {
  type ModifierSchema,
  ParamError,
  type ParamValues,
  sanitizeParams,
  validateParams,
} from "./param_schema";
import type {
  PipelineContext,
  SelectionMask as SelectionMaskType,
  ValidationResult,
} from "./types";
import { SelectionMask } from "./types";

/**
 * Runtime capability flags for a modifier. Independent and can co-occur
 * (e.g. DrawRibbon both transforms data and draws). Used by the pipeline
 * for auto-positioning, selection scoping, and visibility — not UI labels.
 */
export enum ModifierCapability {
  /** Reads context.currentSelection. Drives default selection scoping. */
  ConsumesSelection = "consumes-selection",
  /** Writes to context.outputs.selections / context.currentSelection. */
  ProducesSelection = "produces-selection",
  /** Returns a Frame distinct from input (filters atoms, adds blocks, etc). */
  TransformsData = "transforms-data",
  /**
   * Publishes surface geometry into `context.outputs.surfaces` for a paired draw
   * step to paint. Runs after every frame edit and before any draw, so the
   * geometry it computes is the geometry the user is looking at.
   */
  ProducesGeometry = "produces-geometry",
  /** Performs render side-effects via ctx.object.artist. */
  Draws = "draws",
  /**
   * Reads the frame as one periodic cell (tiles it, follows atoms across
   * it). Placed before any {@link EndsPeriodicCell} step.
   */
  NeedsPeriodicCell = "needs-periodic-cell",
  /**
   * Turns the periodic cell into a finite set of atoms (a crystal viewer's
   * boundary copies): steps after it see no periodicity.
   */
  EndsPeriodicCell = "ends-periodic-cell",
  /**
   * Writes the frame's `bonds` block from geometry (`Create bonds`). Placed
   * after every {@link EndsPeriodicCell} step: Boundary copies atoms alone
   * and cannot carry a bonds block, and the bonds belong to its copies.
   */
  PerceivesBonds = "perceives-bonds",
}

/**
 * A modifier that computes geometry but does not paint it.
 *
 * The pair is the point: an algorithm modifier publishes a {@link SurfacePart}
 * list and the draw companion it creates here owns colour, opacity, and
 * visibility. Adding a seventh surface algorithm is then one more producer and
 * no renderer work — the same split that lets a DataSource bring Particles and
 * Bonds along with it.
 */
export interface GeometryProducer {
  /**
   * Build the draw companion to attach beneath this modifier.
   * {@link ModifierPipeline.addModifier} calls it; nothing else should.
   */
  createDraw(): Modifier;
}

export function producesGeometry(
  modifier: Modifier,
): modifier is Modifier & GeometryProducer {
  return (
    modifier.capabilities.has(ModifierCapability.ProducesGeometry) &&
    typeof (modifier as Partial<GeometryProducer>).createDraw === "function"
  );
}

/**
 * A modifier whose output only a shared draw layer paints: `Create bonds`
 * writes the frame's `bonds` block, and only a `Bonds` layer draws bonds. A
 * file read without bonds never auto-attached that layer, so the perceived
 * topology would go unseen.
 *
 * Unlike a {@link GeometryProducer}'s companion, the layer is shared, not
 * owned: one `Bonds` layer paints every bond in the frame, whoever made it.
 * {@link ModifierPipeline.addModifier} adds it only when no layer of that
 * name is present.
 */
export interface SharedDrawUser {
  /** Build the shared draw layer; only called when the pipeline lacks one. */
  createSharedDraw(): Modifier;
}

export function usesSharedDraw(
  modifier: Modifier,
): modifier is Modifier & SharedDrawUser {
  return (
    typeof (modifier as Partial<SharedDrawUser>).createSharedDraw === "function"
  );
}

/**
 * Base interface for all modifiers in the pipeline.
 */
export interface Modifier {
  /** Unique identifier for this modifier instance. */
  readonly id: string;

  /** Human-readable name for UI display. */
  readonly name: string;

  /**
   * Stable type id (`slice`, `plugin.<id>.<kind>`): what a saved project
   * records and the registry builds from. Never changes when {@link name}
   * does.
   */
  readonly typeId: string;

  /** Whether this modifier is currently enabled. */
  enabled: boolean;

  /**
   * Optional `#RRGGBB` highlight color for selection-producing modifiers.
   * Null = theme default. Non-producers ignore it.
   */
  highlightColor: string | null;

  /** Runtime capabilities. See {@link ModifierCapability}. */
  readonly capabilities: ReadonlySet<ModifierCapability>;

  /**
   * Selection scope consumed by this modifier. Null means the full current
   * frame. Only selection-producing modifiers may be referenced here.
   */
  selectionScopeId: string | null;

  /**
   * Optional source node that owns this modifier in the pipeline tree. This is
   * UI / lifecycle ownership only; it never changes selection semantics.
   */
  sourceOwnerId: string | null;

  /**
   * **Auto-attach-only** predicate. When a frame is loaded and a probe
   * of this class returns `true`, the modifier is automatically inserted
   * into the pipeline. Default is `false`.
   *
   * This is NOT "can the user add this step". Use {@link isApplicable}
   * for menu enablement. Analysis / optional viz must keep `matches`
   * false or they will fire on every load (and can overwrite colors /
   * spawn surfaces).
   *
   * - Auto-attaching modifiers (Particles, Ribbon, Simulation cell,
   *   Isosurface) override to return true based on frame contents
   *   (e.g., `frame.box` defined).
   * - User-opt-in modifiers (Slice, ExpressionSelect, ...)
   *   inherit the BaseModifier default of `false`.
   *
   * MUST NOT mutate the frame. Throws are caught upstream and treated
   * as no-match.
   */
  matches(frame: Frame): boolean;

  /**
   * Applicability predicate. Returns `true` when this modifier can run
   * on `frame` without producing garbage or crashing — distinct from
   * {@link matches}, which decides whether to auto-attach.
   *
   * Default is `true` (most modifiers are universally applicable). Only
   * data-gated modifiers (e.g. BackboneRibbon, which requires protein
   * backbone columns) override this.
   *
   * Used by the manual-add picker to disable inapplicable entries, and
   * by `apply()` as a defensive guard against being run on a frame
   * whose topology has changed since the modifier was added.
   */
  isApplicable(frame: Frame): boolean;

  /** Validate that this modifier can be applied to the input frame. */
  validate(input: Frame, context: PipelineContext): ValidationResult;

  /**
   * Apply this modifier to the input frame, producing a new frame.
   * Modifiers should not mutate the input frame.
   *
   * Draw modifiers return the input frame unchanged and instead perform
   * render side-effects via `context.object.artist`. They inspect
   * `context.changeKind` to decide between full rebuild and
   * position-only update.
   *
   * May return a `Promise<Frame>` when the modifier needs to await
   * async work whose completion gates downstream pipeline steps —
   * notably `DrawAtomModifier` / `DrawBondModifier`, which await shader
   * compilation before registering atom/bond buffers in
   * `SceneIndex`. Returning the bare `Frame` synchronously is still
   * legal (and remains the common case for pure data transforms).
   * `ModifierPipeline.compute` `await`s every apply() so both forms
   * work transparently.
   */
  apply(input: Frame, context: PipelineContext): Frame | Promise<Frame>;

  /**
   * Sync this modifier's render layer to `visible`. Default no-op on
   * `BaseModifier`; `Draws`-capability modifiers override (mesh
   * `setEnabled`, ribbon `setVisible`, …). `MolvisApp.applyPipeline`
   * calls this with `m.enabled` after every compute() so toggling a
   * modifier's checkbox in the UI hides its mesh.
   */
  applyVisibility(object: MolecularObject, visible: boolean): void;

  /**
   * Discard what the last presented run drew. Called when a missing
   * selection scope skips apply().
   */
  cleanup?(object: MolecularObject): void;

  /**
   * Optional teardown when the modifier is removed from the pipeline.
   * Side-effect modifiers (e.g. Camera track) stop observers here.
   */
  onRemoved?(): void;

  /** Declared parameters and data flow (see `param_schema.ts`). */
  readonly schema: ModifierSchema;

  /** Current value of every declared parameter; a fresh copy. */
  params(): ParamValues;

  /**
   * Apply a partial parameter record. Throws a `ParamError` naming every
   * field that breaks the schema, applying nothing.
   */
  setParams(patch: unknown): void;

  /**
   * Apply a saved record leniently: each field that breaks the schema keeps
   * its value. Returns the problems with the dropped fields.
   */
  restoreParams(saved: unknown): string[];
}

/**
 * Abstract base class for modifiers with common functionality.
 */
export abstract class BaseModifier implements Modifier {
  public enabled = true;
  public selectionScopeId: string | null = null;
  public sourceOwnerId: string | null = null;
  /**
   * Optional hex color (`#RRGGBB`) that overrides the theme selection color
   * for this selection producer's highlight. `null` falls back to the theme.
   * Non-producer modifiers ignore it.
   */
  public highlightColor: string | null = null;
  protected _name: string;

  constructor(
    public readonly id: string,
    name: string,
    public readonly capabilities: ReadonlySet<ModifierCapability>,
  ) {
    this._name = name;
  }

  /** Human-readable name for UI display. May be overridden by subclasses. */
  get name(): string {
    return this._name;
  }

  /**
   * The `static readonly TYPE` of this modifier's own class — not an
   * ancestor's, so a subclass cannot silently save as its parent.
   */
  get typeId(): string {
    const type: unknown = Object.hasOwn(this.constructor, "TYPE")
      ? (this.constructor as { TYPE?: unknown }).TYPE
      : undefined;
    if (typeof type !== "string" || type === "") {
      throw new Error(`${this.constructor.name} declares no TYPE`);
    }
    return type;
  }

  /** Default: not auto-attached. Subclasses override to opt in. */
  matches(_frame: Frame): boolean {
    return false;
  }

  /** Default: applicable to every frame. Data-gated modifiers override. */
  isApplicable(_frame: Frame): boolean {
    return true;
  }

  /**
   * Default validation: always valid.
   * Override in subclasses for specific validation logic.
   */
  validate(_input: Frame, _context: PipelineContext): ValidationResult {
    return { valid: true };
  }

  /**
   * Bring the modifier's render layer in line with `visible`. Default:
   * no-op (most modifiers don't own a renderable layer). `Draws`-
   * capability modifiers override to call e.g. `mesh.setEnabled(visible)`
   * or `ribbonRenderer.setVisible(visible)`. Invoked from
   * `MolvisApp.applyPipeline` after every `compute()` so disabling a
   * modifier in the UI hides its mesh on the next pipeline tick — and
   * re-enabling it restores visibility without forcing a full rebuild.
   */
  applyVisibility(_object: MolecularObject, _visible: boolean): void {
    // no-op
  }

  /** Optional teardown; see {@link Modifier.onRemoved}. */
  onRemoved(): void {
    // no-op
  }

  /** Every modifier declares its parameters and data flow. */
  abstract readonly schema: ModifierSchema;

  /**
   * Reads each declared parameter from the property of the same name.
   * A modifier whose state is not shaped that way overrides this and
   * {@link assignParams} together.
   */
  params(): ParamValues {
    const self = this as unknown as ParamValues;
    const values: ParamValues = {};
    for (const key of Object.keys(this.schema.params)) {
      values[key] = structuredClone(self[key]);
    }
    return values;
  }

  setParams(patch: unknown): void {
    const next = validateParams(this.schema.params, patch, this.params());
    const problems = this.checkParams(next);
    if (problems.length > 0) throw new ParamError(problems);
    this.assignParams(next);
  }

  restoreParams(saved: unknown): string[] {
    const current = this.params();
    const { values, dropped } = sanitizeParams(
      this.schema.params,
      saved,
      current,
    );
    // A field a cross-field check refuses keeps its current value too.
    const problems = this.checkParams(values);
    for (const problem of problems) {
      const key = /^\w+/.exec(problem)?.[0];
      if (key !== undefined && key in values) values[key] = current[key];
    }
    this.assignParams(values);
    return [...dropped, ...problems];
  }

  /**
   * Checks the schema cannot state field by field (`min` ≤ `max`). Returns
   * problems as `path: reason`, the path starting with the field it
   * concerns. Default: none.
   */
  protected checkParams(_values: ParamValues): string[] {
    return [];
  }

  /** Writes checked values back; see {@link params}. */
  protected assignParams(values: ParamValues): void {
    const self = this as unknown as ParamValues;
    for (const key of Object.keys(this.schema.params)) {
      self[key] = values[key];
    }
  }

  /**
   * Apply this modifier. Must be implemented by subclasses. May return
   * `Promise<Frame>` when the modifier awaits async work that must
   * complete before subsequent pipeline steps run (e.g. shader compile
   * inside Draw modifiers). See {@link Modifier.apply} for details.
   */
  abstract apply(
    input: Frame,
    context: PipelineContext,
  ): Frame | Promise<Frame>;

  /**
   * Helper: Get the effective selection for this modifier.
   * Modifiers that consume selection use currentSelection by default.
   * Modifiers that don't consume selection use "all" by default.
   */
  protected getEffectiveSelection(
    context: PipelineContext,
    frameSize: number,
  ): SelectionMaskType {
    if (this.capabilities.has(ModifierCapability.ConsumesSelection)) {
      return context.currentSelection;
    }
    return SelectionMask.all(frameSize);
  }
}
