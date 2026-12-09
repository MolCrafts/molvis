import type { Frame } from "@molcrafts/molvis-core/molrs";
import { idColumnRowMap } from "../pipeline/atom_identity";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import type { PipelineContext, ValidationResult } from "../pipeline/types";
import { SelectionMask } from "../pipeline/types";
import {
  type MaskFileParseResult,
  parseMaskFile,
} from "../selection/mask_file";

/**
 * Selection producer backed by a MolVis mask file: a set of atom ids (the
 * molrs canonical `id` column, u32 — see `selection/mask_file.ts`). Replace
 * semantics, like {@link ExpressionSelectionModifier} /
 * `SelectTypeModifier`.
 *
 * Ids are resolved against the frame at this modifier's pipeline position
 * (post any upstream delete/replicate). Place it right after the data
 * source(s) unless it is intentionally scoping a later subset.
 */
export class SelectMaskModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "select-mask";
  static readonly NAME = "Select from mask";

  private _ids: number[] = [];
  private _expectedCount: number | null = null;
  private _sourceLabel: string | null = null;

  constructor(id = "select-mask-default") {
    super(
      id,
      SelectMaskModifier.NAME,
      new Set([ModifierCapability.ProducesSelection]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {
      ids: {
        kind: "list",
        label: "Atom ids",
        description: "Atom ids (molrs id column) the mask selects",
        default: [],
        item: {
          kind: "number",
          label: "Id",
          default: 0,
          min: 0,
          integer: true,
        },
      },
      expectedCount: {
        kind: "number",
        label: "Declared atoms",
        description:
          "Atom count the mask's @atoms directive declares; null when it declares none",
        default: null,
        nullable: true,
        min: 0,
        integer: true,
      },
      sourceLabel: {
        kind: "string",
        label: "Source",
        description: "File the mask was read from; null when unknown",
        default: null,
        nullable: true,
      },
    },
    io: { reads: ["atoms.id"], writes: [], produces: ["selection"] },
  };

  override params(): ParamValues {
    return {
      ids: [...this._ids],
      expectedCount: this._expectedCount,
      sourceLabel: this._sourceLabel,
    };
  }

  protected override assignParams(values: ParamValues): void {
    this.ids = values.ids as number[];
    this._expectedCount = values.expectedCount as number | null;
    this._sourceLabel = values.sourceLabel as string | null;
  }

  /** Selected atom ids (molrs `id` column), sorted ascending and deduplicated. */
  get ids(): readonly number[] {
    return this._ids;
  }
  set ids(value: readonly number[]) {
    this._ids = [...new Set(value)].sort((a, b) => a - b);
  }

  /** Value of the optional `@atoms` directive, or null. */
  get expectedCount(): number | null {
    return this._expectedCount;
  }

  /** Source filename (or other label) for UI display, or null. */
  get sourceLabel(): string | null {
    return this._sourceLabel;
  }

  /**
   * Parse mask text and replace this selector's mask. Throws
   * {@link MaskFileSyntaxError} on malformed content; callers surface it as
   * a user-facing error rather than a crash.
   */
  setMaskText(
    text: string,
    opts?: { sourceName?: string },
  ): MaskFileParseResult {
    const parsed = parseMaskFile(text);
    this._ids = parsed.ids;
    this._expectedCount = parsed.expectedCount;
    this._sourceLabel = opts?.sourceName ?? null;
    return parsed;
  }

  validate(input: Frame, _context: PipelineContext): ValidationResult {
    const atoms = input.has("atoms") ? input.get("atoms") : undefined;
    const atomCount = atoms?.nRows ?? 0;
    const warnings: string[] = [];
    if (this._expectedCount !== null && this._expectedCount !== atomCount) {
      warnings.push(
        `mask declares @atoms ${this._expectedCount} but the frame has ${atomCount} atoms`,
      );
    }

    const errors: string[] = [];
    const idMap = atoms ? idColumnRowMap(atoms) : null;
    if (this._ids.length > 0 && idMap === null) {
      errors.push(
        "mask selects by atom id but the frame has no `id` column to resolve against",
      );
    } else if (idMap !== null) {
      const unknown = this._ids.filter((id) => !idMap.has(id));
      if (unknown.length > 0) {
        const shown = unknown.slice(0, 10);
        const more =
          unknown.length > shown.length
            ? ` (+${unknown.length - shown.length} more)`
            : "";
        errors.push(
          `mask atom ids not present in frame: ${shown.join(", ")}${more}`,
        );
      }
    }

    if (errors.length > 0) return { valid: false, errors, warnings };
    return { valid: true, warnings };
  }

  apply(input: Frame, context: PipelineContext): Frame {
    const atoms = input.has("atoms") ? input.get("atoms") : undefined;
    const atomCount = atoms?.nRows ?? 0;
    const idMap = atoms ? idColumnRowMap(atoms) : null;
    // validate() is the loud gate; when the frame carries no `id` column the
    // mask cannot be resolved, so select nothing rather than mis-index rows.
    const rows =
      idMap !== null
        ? this._ids
            .map((id) => idMap.get(id))
            .filter((row): row is number => row !== undefined)
        : [];
    const mask = SelectionMask.fromIndices(atomCount, rows);
    context.outputs.selections.set(this.id, mask);
    context.currentSelection = mask;
    return input;
  }
}
