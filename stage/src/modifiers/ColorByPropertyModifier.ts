import type { Block, Frame, NumericColumn } from "@molcrafts/molvis-core/molrs";
import {
  buildCategoricalColorLookup,
  getColorMap,
  type LinearRGB,
  listContinuousColorMaps,
} from "../artist/palette";
import {
  COLOR_OVERRIDE_B,
  COLOR_OVERRIDE_G,
  COLOR_OVERRIDE_R,
} from "../color_override_keys";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import { STYLE_CATEGORICAL } from "../pipeline/step_cache";
import type { PipelineContext } from "../pipeline/types";
import { DType } from "../utils/dtype";
import { cloneFrameWithAtoms } from "./structure_order_shared";

const NEUTRAL: LinearRGB = [0.5, 0.5, 0.5];

export interface ColorByPropertyConfig {
  /** Column name in atoms Block. Empty string = disabled. */
  columnName: string;
  /** Continuous map from listContinuousColorMaps(). */
  colorMap: string;
  /** Map low values to the high end of the ramp. */
  reverse: boolean;
  /** Manual range override. null = auto-detect. */
  range: { min: number; max: number } | null;
  /** Clamp out-of-range values (true) or fade to gray (false). */
  clampOutOfRange: boolean;
  /**
   * Treat a NUMERIC column as categorical (distinct color per distinct value
   * via the categorical palette) instead of the continuous ramp. Used
   * to color by `source_id`. String columns are always categorical regardless.
   */
  categorical: boolean;
}

/**
 * The parameters of Color by Property, starting at `defaults` (Color by
 * Type starts on the categorical `element` column). A manual range is
 * `autoRange: false` with `rangeMin` / `rangeMax`; under `autoRange` those
 * keep the last manual range.
 */
export function colorByPropertySchema(defaults: {
  columnName: string;
  categorical: boolean;
}): ModifierSchema {
  return {
    params: {
      columnName: {
        kind: "string",
        label: "Column",
        description: "Atom column to color by; blank colors nothing",
        default: defaults.columnName,
      },
      colorMap: {
        kind: "enum",
        label: "Color map",
        description: "Ramp a numeric column is mapped onto",
        options: listContinuousColorMaps(),
        default: "viridis",
      },
      reverse: {
        kind: "boolean",
        label: "Reverse",
        description: "Map low values to the high end of the ramp",
        default: false,
      },
      autoRange: {
        kind: "boolean",
        label: "Automatic range",
        description: "Map the column's own min..max onto the color ramp",
        default: true,
      },
      rangeMin: {
        kind: "number",
        label: "Range min",
        description: "Value at the start of the ramp when the range is manual",
        default: 0,
      },
      rangeMax: {
        kind: "number",
        label: "Range max",
        description: "Value at the end of the ramp when the range is manual",
        default: 1,
      },
      clampOutOfRange: {
        kind: "boolean",
        label: "Clamp out-of-range",
        description: "Clamp values outside the range to its end colors",
        default: true,
      },
      categorical: {
        kind: "boolean",
        label: "Categorical",
        description:
          "One color per distinct value of a numeric column (string columns always are)",
        default: defaults.categorical,
      },
    },
    io: {
      reads: ["atoms.*", STYLE_CATEGORICAL],
      writes: [
        `atoms.${COLOR_OVERRIDE_R}`,
        `atoms.${COLOR_OVERRIDE_G}`,
        `atoms.${COLOR_OVERRIDE_B}`,
      ],
      produces: [],
    },
  };
}

/**
 * ColorByPropertyModifier — colors atoms by any per-atom column.
 *
 * Numeric columns → selected continuous ramp via `ColorMap.sample(t)`
 * String columns → categorical coloring via the selected tab10/ovito strategy
 *
 * Injects __color_r/g/b Float64Array columns into the output Frame.
 */
export class ColorByPropertyModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "color-by-property";
  private _config: ColorByPropertyConfig = {
    columnName: "",
    colorMap: "viridis",
    reverse: false,
    range: null,
    clampOutOfRange: true,
    categorical: false,
  };
  /** The last manual range, kept while the range is automatic. */
  private manualRange = { min: 0, max: 1 };

  /** Detected min/max — populated by inspect(), exposed for UI display. */
  public detectedRange: { min: number; max: number } | null = null;

  /** Available colorable columns — populated by inspect(), exposed for UI dropdown. */
  public availableColumns: { name: string; dtype: string }[] = [];

  constructor(id = "color-by-property-default") {
    super(
      id,
      "Color by Property",
      new Set([ModifierCapability.TransformsData]),
    );
  }

  readonly schema: ModifierSchema = colorByPropertySchema({
    columnName: "",
    categorical: false,
  });

  override params(): ParamValues {
    return {
      columnName: this.columnName,
      colorMap: this.colorMap,
      reverse: this.reverse,
      autoRange: this.range === null,
      rangeMin: this.manualRange.min,
      rangeMax: this.manualRange.max,
      clampOutOfRange: this.clampOutOfRange,
      categorical: this.categorical,
    };
  }

  protected override checkParams(values: ParamValues): string[] {
    const min = values.rangeMin as number;
    const max = values.rangeMax as number;
    return !values.autoRange && min > max
      ? [`rangeMin: ${min} exceeds rangeMax ${max}`]
      : [];
  }

  protected override assignParams(values: ParamValues): void {
    this.manualRange = {
      min: values.rangeMin as number,
      max: values.rangeMax as number,
    };
    this.columnName = values.columnName as string;
    this.colorMap = values.colorMap as string;
    this.reverse = values.reverse as boolean;
    this.range = values.autoRange ? null : this.manualRange;
    this.clampOutOfRange = values.clampOutOfRange as boolean;
    this.categorical = values.categorical as boolean;
  }

  get columnName(): string {
    return this._config.columnName;
  }
  set columnName(v: string) {
    this._config.columnName = v;
  }

  get colorMap(): string {
    return this._config.colorMap;
  }
  set colorMap(name: string) {
    if (getColorMap(name).kind !== "continuous") {
      throw new Error(
        `Color by Property requires a continuous colormap, got '${name}'`,
      );
    }
    this._config.colorMap = name;
  }

  get reverse(): boolean {
    return this._config.reverse;
  }
  set reverse(value: boolean) {
    this._config.reverse = value;
  }

  get range(): { min: number; max: number } | null {
    return this._config.range;
  }
  set range(v: { min: number; max: number } | null) {
    this._config.range = v && { ...v };
    if (v) this.manualRange = { ...v };
  }

  get clampOutOfRange(): boolean {
    return this._config.clampOutOfRange;
  }
  set clampOutOfRange(v: boolean) {
    this._config.clampOutOfRange = v;
  }

  get categorical(): boolean {
    return this._config.categorical;
  }
  set categorical(v: boolean) {
    this._config.categorical = v;
  }

  /**
   * Only gates the `source_id` column: not applicable when coloring by
   * `source_id` but the frame has no such column (single-source / no combine).
   * Every other column is universally applicable (default).
   */
  isApplicable(frame: Frame): boolean {
    if (this._config.columnName !== "source_id") return true;
    const atoms = frame.has("atoms") ? frame.get("atoms") : undefined;
    return !!atoms && atoms.has("source_id");
  }

  inspect(frame: Frame): void {
    if (!frame.has("atoms")) {
      this.availableColumns = [];
      this.detectedRange = null;
      return;
    }
    const atoms = frame.get("atoms");
    this.availableColumns = discoverColorableColumns(atoms);

    if (!this._config.columnName || !atoms.has(this._config.columnName)) {
      this.detectedRange = null;
      return;
    }

    const data = numericValues(atoms, this.columnName);
    this.detectedRange = data ? detectRange(data, atoms.nRows) : null;
  }

  apply(input: Frame, context: PipelineContext): Frame {
    const { columnName, categorical, range, clampOutOfRange, reverse } =
      this._config;
    if (!columnName || !input.has("atoms")) return input;
    const atoms = input.get("atoms");
    const atomCount = atoms.nRows;
    if (atomCount === 0 || !atoms.has(columnName)) return input;

    const dtype = atoms.dtype(columnName);
    const data =
      dtype === DType.String
        ? (atoms.copy(columnName) as string[])
        : numericValues(atoms, columnName, dtype);
    if (!data) return input;

    const colorR = new Float64Array(atomCount);
    const colorG = new Float64Array(atomCount);
    const colorB = new Float64Array(atomCount);

    if (Array.isArray(data) || categorical) {
      // Keep uint64 IDs exact. Missing numeric values do not take a swatch.
      const keys = Array.from<string | number | bigint, string | null>(
        data,
        (v) =>
          typeof v === "number" && !Number.isFinite(v)
            ? null
            : String(v ?? "UNK"),
      );
      const lookup = buildCategoricalColorLookup(
        keys.filter((key) => key !== null),
        {
          strategy:
            context.object?.services?.styleManager?.getCategoricalStrategy(),
        },
      );
      for (let i = 0; i < atomCount; i++) {
        const key = keys[i];
        const rgb = key === null ? NEUTRAL : (lookup.get(key) ?? NEUTRAL);
        [colorR[i], colorG[i], colorB[i]] = rgb;
      }
    } else {
      const cm = getColorMap(this.colorMap);
      const { min, max } = range ??
        detectRange(data, atomCount) ?? { min: 0, max: 0 };
      const span = max - min;
      for (let i = 0; i < atomCount; i++) {
        const value = Number(data[i]);
        const outside = value < min || value > max;
        if (!Number.isFinite(value) || (!clampOutOfRange && outside)) {
          [colorR[i], colorG[i], colorB[i]] = NEUTRAL;
          continue;
        }
        const t = span > 0 ? (value - min) / span : 0;
        [colorR[i], colorG[i], colorB[i]] = cm.sample(reverse ? 1 - t : t);
      }
    }

    const result = cloneFrameWithAtoms(input);
    if (!result) return input;
    const resultAtoms = result.get("atoms");
    resultAtoms.set(COLOR_OVERRIDE_R, colorR);
    resultAtoms.set(COLOR_OVERRIDE_G, colorG);
    resultAtoms.set(COLOR_OVERRIDE_B, colorB);
    return result;
  }
}

function numericValues(
  block: Block,
  columnName: string,
  dtype = block.dtype(columnName),
): NumericColumn | null {
  switch (dtype) {
    case DType.Float:
    case DType.Uint:
    case DType.U32:
    case DType.Int:
      return block.view(columnName);
    default:
      return null;
  }
}

function detectRange(
  data: NumericColumn,
  count: number,
): { min: number; max: number } | null {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < count; i++) {
    const v = Number(data[i]);
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return min <= max ? { min, max } : null;
}

const SKIP_COLUMNS = new Set(["atomi", "atomj"]);

function discoverColorableColumns(
  block: Block,
): { name: string; dtype: string }[] {
  const result: { name: string; dtype: string }[] = [];
  for (const key of block.keys()) {
    if (SKIP_COLUMNS.has(key)) continue;
    if (key.startsWith("__")) continue;
    const dtype = block.dtype(key);
    if (dtype) {
      result.push({ name: key, dtype });
    }
  }
  return result;
}
