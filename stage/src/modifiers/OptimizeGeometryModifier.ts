import type { Frame } from "@molcrafts/molvis-core/molrs";
import { type OptimizeOptions, optimizeFrame } from "../optimize";

/** The force fields a molecule is relaxed under. */
const FORCE_FIELDS = ["uff", "mmff94", "mmff94s"] as const;
type ForceField = (typeof FORCE_FIELDS)[number];

import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { hasAtoms } from "./molecule_input";

/**
 * Relaxes the structure's geometry under a force field on the compute worker
 * ({@link optimizeFrame}), replacing its coordinates; atoms and bonds are kept.
 */
export class OptimizeGeometryModifier extends BaseModifier {
  static readonly TYPE: string = "optimize-geometry";
  static readonly NAME = "Optimize Geometry";

  private _potential: ForceField = "uff";
  private _maxSteps = 200;
  private _forceTol = 0.05;

  constructor(id = "optimize-geometry-default") {
    super(
      id,
      OptimizeGeometryModifier.NAME,
      new Set([ModifierCapability.TransformsData]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {
      potential: {
        kind: "enum",
        label: "Force field",
        description: "Energy model the geometry is relaxed under",
        default: "uff",
        options: FORCE_FIELDS,
      },
      maxSteps: {
        kind: "number",
        label: "Maximum steps",
        description: "Minimizer steps before it stops unconverged",
        default: 200,
        min: 1,
        integer: true,
      },
      forceTol: {
        kind: "number",
        label: "Force tolerance",
        description:
          "Stop once the largest force falls below this (energy units / Å)",
        default: 0.05,
        min: 0,
      },
    },
    io: {
      reads: [
        "atoms.atomic_number",
        "atoms.element",
        "atoms.x",
        "atoms.y",
        "atoms.z",
        "bonds",
      ],
      writes: ["atoms.x", "atoms.y", "atoms.z"],
      produces: [],
    },
  };

  get potential(): ForceField {
    return this._potential;
  }

  set potential(value: ForceField) {
    this._potential = value;
  }

  get maxSteps(): number {
    return this._maxSteps;
  }

  set maxSteps(value: number) {
    this._maxSteps = value;
  }

  get forceTol(): number {
    return this._forceTol;
  }

  set forceTol(value: number) {
    this._forceTol = value;
  }

  apply(input: Frame, _context: PipelineContext): Frame | Promise<Frame> {
    if (!hasAtoms(input)) return input;
    const options: OptimizeOptions = {
      potential: this._potential,
      maxSteps: this._maxSteps,
      forceTol: this._forceTol,
    };
    return optimizeFrame(input, options);
  }
}
