import { AtomSpecies } from "@molcrafts/molvis-core";
import type { Frame } from "@molcrafts/molvis-core/molrs";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { filterAtoms } from "./filter_atoms";

/**
 * Modifier that hides hydrogen atoms from the scene.
 * Filters atoms where element === "H" and remaps topology.
 */
export class HideHydrogensModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "hide-hydrogens";
  private _hideHydrogens = true;

  constructor(id = "hide-hydrogens-default") {
    super(id, "Hide Hydrogens", new Set([ModifierCapability.TransformsData]));
  }

  readonly schema: ModifierSchema = {
    params: {
      hideHydrogens: {
        kind: "boolean",
        label: "Hide hydrogens",
        description: "Drop hydrogen atoms and their bonds",
        default: true,
      },
    },
    io: {
      reads: ["atoms.element", "atoms.atomic_number"],
      writes: ["atoms", "bonds"],
      produces: [],
    },
  };

  get hideHydrogens(): boolean {
    return this._hideHydrogens;
  }

  set hideHydrogens(value: boolean) {
    this._hideHydrogens = value;
  }

  apply(input: Frame, context: PipelineContext): Frame {
    if (!this._hideHydrogens) return input;

    if (!input.has("atoms")) return input;
    const species = new AtomSpecies(input.get("atoms"));

    if (!species.has())
      throw new Error(
        "Hide hydrogens needs atomic_number or an element column",
      );
    const elements = species.symbols();

    return filterAtoms(
      input,
      (row) => elements[row] !== "H",
      context.outputs.selections,
    );
  }
}
