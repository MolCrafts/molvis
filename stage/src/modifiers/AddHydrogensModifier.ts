import { addHydrogens, type Frame } from "@molcrafts/molvis-core/molrs";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { hasAtoms, withAtomicNumbers } from "./molecule_input";

/**
 * Caps every heavy atom's unfilled valence with explicit hydrogens (molrs
 * `add_hydrogens`), placed at standard X–H lengths along the directions that
 * complete the valence. A drawn structure enters the pipeline with no
 * explicit hydrogens; this step is how the user asks for them.
 */
export class AddHydrogensModifier extends BaseModifier {
  static readonly TYPE: string = "add-hydrogens";
  static readonly NAME = "Add Hydrogens";

  constructor(id = "add-hydrogens-default") {
    super(
      id,
      AddHydrogensModifier.NAME,
      new Set([ModifierCapability.TransformsData]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {},
    io: {
      reads: ["atoms.atomic_number", "atoms.element", "bonds"],
      writes: ["atoms", "bonds"],
      produces: [],
    },
  };

  apply(input: Frame, _context: PipelineContext): Frame {
    if (!hasAtoms(input)) return input;
    return addHydrogens(withAtomicNumbers(input));
  }
}
