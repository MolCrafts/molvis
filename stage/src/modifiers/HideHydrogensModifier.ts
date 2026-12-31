import { AtomSpecies } from "@molcrafts/molvis-core";
import type { Frame } from "@molcrafts/molvis-core/molrs";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { PipelineContext } from "../pipeline/types";
import { filterAtoms } from "./filter_atoms";

/**
 * Modifier that hides hydrogen atoms from the scene.
 * Filters atoms where element === "H" and remaps topology.
 */
export class HideHydrogensModifier extends BaseModifier {
  private _hideHydrogens = true;

  constructor(id = "hide-hydrogens-default") {
    super(id, "Hide Hydrogens", new Set([ModifierCapability.TransformsData]));
  }

  get hideHydrogens(): boolean {
    return this._hideHydrogens;
  }

  set hideHydrogens(value: boolean) {
    this._hideHydrogens = value;
  }

  getCacheKey(): string {
    return `${super.getCacheKey()}:${this._hideHydrogens}`;
  }

  apply(input: Frame, _context: PipelineContext): Frame {
    if (!this._hideHydrogens) return input;

    if (!input.has("atoms")) return input;
    const species = new AtomSpecies(input.get("atoms"));

    if (!species.has())
      throw new Error(
        "Hide hydrogens needs atomic_number or an element column",
      );
    const elements = species.symbols();

    return filterAtoms(input, (row) => elements[row] !== "H");
  }
}
