import { Conformer, type Frame } from "@molcrafts/molvis-core/molrs";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { hasAtoms, withAtomicNumbers } from "./molecule_input";

/**
 * Embeds the structure in 3D from its bonds (ETKDG distance geometry, molrs
 * `Conformer`), replacing its coordinates. Hydrogens are not added here: an
 * {@link AddHydrogensModifier} before this step gives the embedding its
 * hydrogens, and without one the heavy atoms are embedded alone.
 */
export class GenerateConformerModifier extends BaseModifier {
  static readonly TYPE: string = "generate-conformer";
  static readonly NAME = "Generate 3D Conformer";

  private _seed = 42;
  private _maxIterations = 0;

  constructor(id = "generate-conformer-default") {
    super(
      id,
      GenerateConformerModifier.NAME,
      new Set([ModifierCapability.TransformsData]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {
      seed: {
        kind: "number",
        label: "Seed",
        description:
          "Random seed of the embedding; the same seed gives the same conformer",
        default: 42,
        min: 0,
        integer: true,
      },
      maxIterations: {
        kind: "number",
        label: "Attempts",
        description: "Embedding attempts; 0 tries ten per atom",
        default: 0,
        min: 0,
        integer: true,
      },
    },
    io: {
      reads: ["atoms.atomic_number", "atoms.element", "bonds"],
      writes: ["atoms.x", "atoms.y", "atoms.z"],
      produces: [],
    },
  };

  get seed(): number {
    return this._seed;
  }

  set seed(value: number) {
    this._seed = value;
  }

  get maxIterations(): number {
    return this._maxIterations;
  }

  set maxIterations(value: number) {
    this._maxIterations = value;
  }

  apply(input: Frame, _context: PipelineContext): Frame {
    if (!hasAtoms(input)) return input;
    const conformer = new Conformer(false, this._maxIterations, this._seed);
    let embedded: Frame;
    try {
      embedded = conformer.generate(withAtomicNumbers(input));
    } finally {
      conformer.free();
    }
    keepCentroid(input, embedded);
    return embedded;
  }
}

/**
 * Move each connected fragment of `embedded` so its centroid is the same
 * fragment's in `input`: the embedding changes a molecule's shape, not where
 * it was drawn, and separate molecules keep the arrangement of the drawing
 * (the embedding itself places unbonded fragments hundreds of ångströms
 * apart).
 */
function keepCentroid(input: Frame, embedded: Frame): void {
  const fragment = fragmentOf(input);
  const source = input.get("atoms");
  const target = embedded.get("atoms");
  const n = fragment.length;
  const count = new Float64Array(n);
  for (const f of fragment) count[f] += 1;
  for (const axis of ["x", "y", "z"] as const) {
    const from = source.copy(axis) as Float64Array;
    const to = target.copy(axis) as Float64Array;
    const shift = new Float64Array(n);
    for (let i = 0; i < n; i++)
      shift[fragment[i]] += (from[i] - to[i]) / count[fragment[i]];
    target.set(
      axis,
      to.map((value, i) => value + shift[fragment[i]]),
    );
  }
}

/** The connected fragment of each atom, as the representative atom's row. */
function fragmentOf(frame: Frame): Int32Array {
  const n = frame.get("atoms").nRows;
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) root = parent[root];
    while (parent[i] !== root) [parent[i], i] = [root, parent[i]];
    return root;
  };
  if (frame.has("bonds")) {
    const bonds = frame.get("bonds");
    const ai = bonds.view("atomi") as BigUint64Array;
    const aj = bonds.view("atomj") as BigUint64Array;
    for (let b = 0; b < bonds.nRows; b++) {
      parent[find(Number(ai[b]))] = find(Number(aj[b]));
    }
  }
  return Int32Array.from({ length: n }, (_, i) => find(i));
}
