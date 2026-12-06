/**
 * OVITO-style **Color by Type**: categorical color by `element` column
 * (falls back to `type` when element is absent — set by the user in the
 * Color by Property panel if needed).
 *
 * Thin preset over {@link ColorByPropertyModifier}; same coloring pipeline.
 */

import type { ModifierSchema } from "../pipeline/param_schema";
import {
  ColorByPropertyModifier,
  colorByPropertySchema,
} from "./ColorByPropertyModifier";

export class ColorByTypeModifier extends ColorByPropertyModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "color-by-type";
  static readonly NAME = "Color by Type";

  override readonly schema: ModifierSchema = colorByPropertySchema({
    columnName: "element",
    categorical: true,
  });

  constructor(id = "color-by-type-default") {
    super(id);
    this._name = ColorByTypeModifier.NAME;
    this.columnName = "element";
    this.categorical = true;
  }
}
