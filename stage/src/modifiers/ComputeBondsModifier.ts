import { AtomSpecies } from "@molcrafts/molvis-core";
import {
  BondPerception,
  coordinationPolyhedra,
  coordinationPolyhedraInCell,
  type Frame,
  withBoundaryPartners,
} from "@molcrafts/molvis-core/molrs";
import { viewAtomCoords } from "../io/atom_coords";
import { shouldDrawBox } from "../io/box_presence";
import { DrawBondModifier } from "../pipeline/draw_bond";
import {
  BaseModifier,
  type GeometryProducer,
  ModifierCapability,
  type SharedDrawUser,
} from "../pipeline/modifier";
import type { ModifierSchema, ParamValues } from "../pipeline/param_schema";
import type {
  CoordinationPolyhedron,
  PipelineContext,
} from "../pipeline/types";
import { normalizeElement } from "../system/elements";
import { logger } from "../utils/logger";
import { isBoundaryCluster } from "./BoundaryModifier";
import { CoordinationPolyhedraModifier } from "./CoordinationPolyhedraModifier";

const CRITERIA = ["covalent", "distance", "pairs"] as const;

/** How a pair of atoms is judged bonded. */
export type BondCriterion = (typeof CRITERIA)[number];

/**
 * One element-pair window of the `pairs` criterion: VESTA's "search A2
 * bonded to A1". An `a1`–`a2` pair (element symbols, either order) bonds
 * at `min <= d <= max` Å; `polyhedra` makes every `a1` atom the centre of a
 * coordination polyhedron of its `a2` partners.
 */
export interface BondPairSpec {
  readonly a1: string;
  readonly a2: string;
  readonly min: number;
  readonly max: number;
  readonly polyhedra: boolean;
}

/** The species a covalent search gives an atom of unknown element. */
const UNKNOWN_COVALENT_SPECIES = "C";

/**
 * Bonds from geometry through molrs `BondPerception.bondFrame`.
 *
 * - `"distance"`: two atoms bond when `minDistance <= d <= cutoff`
 * - `"covalent"`: `minDistance <= d <= (r_i + r_j) * tolerance`
 * - `"pairs"`: VESTA's "Search A2 bonded to A1" — an A1–A2 pair bonds when
 *   `min <= d <= max` of its {@link BondPairSpec}. On a `Boundary` cluster
 *   it first adds the A2 partners outside the boundary of every A1 atom
 *   inside it (VESTA boundary mode 2), so no polyhedron is cut
 *
 * Every criterion bonds across a real cell by minimum image — or, in a cell
 * thinner than twice the search radius, one bond row per lattice image the
 * pair bonds through (`bondImageKeys()` columns). Atoms of unknown element
 * bond as carbon under `covalent` and not at all under `pairs`; atoms
 * parked at the origin by a packer take no part.
 *
 * Data transform first: a new Frame with a rebuilt `bonds` block, placed
 * before `DrawBondModifier` (added with it when the scene has none) so the
 * renderer draws the perceived topology.
 * Geometry producer second: pair specs with `polyhedra` set make every A1
 * atom the centre of a coordination polyhedron, published for the
 * `Coordination polyhedra` companion this modifier brings along.
 */
export class ComputeBondsModifier
  extends BaseModifier
  implements GeometryProducer, SharedDrawUser
{
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "create-bonds";
  criterion: BondCriterion = "covalent";
  /** Longest bond of the `distance` criterion, Å. */
  cutoff = 1.8;
  /** Scale on the summed covalent radii of the `covalent` criterion. */
  tolerance = 1.2;
  /** Pairs closer than this (Å) never bond under `distance` / `covalent`. */
  minDistance = 0.4;
  private specs: BondPairSpec[] = [];

  constructor(id = "compute-bonds-default") {
    super(
      id,
      "Create bonds",
      new Set([
        ModifierCapability.TransformsData,
        ModifierCapability.ProducesGeometry,
        ModifierCapability.PerceivesBonds,
      ]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {
      criterion: {
        kind: "enum",
        label: "Criterion",
        description:
          "covalent: summed covalent radii × tolerance; distance: one cutoff; pairs: per element-pair windows",
        options: CRITERIA,
        default: "covalent",
      },
      cutoff: {
        kind: "number",
        label: "Cutoff",
        description: "Longest bond of the distance criterion",
        default: 1.8,
        min: 0,
        minExclusive: true,
        unit: "Å",
      },
      tolerance: {
        kind: "number",
        label: "Tolerance",
        description: "Scale on the summed covalent radii",
        default: 1.2,
        min: 0,
        minExclusive: true,
      },
      minDistance: {
        kind: "number",
        label: "Min distance",
        description: "Pairs closer than this never bond",
        default: 0.4,
        min: 0,
        unit: "Å",
      },
      pairs: {
        kind: "list",
        label: "Pairs",
        description: "Element-pair bond windows of the pairs criterion",
        default: [],
        item: {
          kind: "record",
          label: "Pair",
          fields: {
            a1: { kind: "element", label: "Element 1", default: "C" },
            a2: { kind: "element", label: "Element 2", default: "C" },
            min: {
              kind: "number",
              label: "Min",
              default: 0,
              min: 0,
              unit: "Å",
            },
            max: {
              kind: "number",
              label: "Max",
              default: 2,
              min: 0,
              minExclusive: true,
              unit: "Å",
            },
            polyhedra: {
              kind: "boolean",
              label: "Polyhedra",
              description:
                "Draw coordination polyhedra around the first element",
              default: false,
            },
          },
        },
      },
    },
    io: {
      reads: ["atoms.x", "atoms.y", "atoms.z", "atoms.element"],
      writes: ["bonds"],
      produces: ["polyhedra"],
    },
  };

  protected override checkParams(values: ParamValues): string[] {
    return (values.pairs as BondPairSpec[]).flatMap((spec, i) =>
      spec.min > spec.max
        ? [`pairs[${i}]: min (${spec.min} Å) exceeds max (${spec.max} Å)`]
        : [],
    );
  }

  /** The draw companion that paints this modifier's polyhedra. */
  createDraw(): CoordinationPolyhedraModifier {
    return new CoordinationPolyhedraModifier();
  }

  /**
   * The `Bonds` layer that paints the perceived bonds — every criterion,
   * every pair spec (with or without polyhedra, as VESTA draws them). The
   * pipeline adds it when the scene has none, e.g. a CIF read without bonds.
   */
  createSharedDraw(): DrawBondModifier {
    return new DrawBondModifier();
  }

  /** Element-pair windows of the `pairs` criterion (copies). */
  get pairs(): readonly BondPairSpec[] {
    return this.specs.map((spec) => ({ ...spec }));
  }
  set pairs(specs: readonly BondPairSpec[]) {
    this.specs = specs.map((spec) => ({ ...spec }));
  }

  /** Whether a pair spec asks for coordination polyhedra. */
  get drawsPolyhedra(): boolean {
    return this.criterion === "pairs" && this.specs.some((s) => s.polyhedra);
  }

  apply(input: Frame, context: PipelineContext): Frame {
    if (!input.has("atoms")) {
      logger.warn("ComputeBonds: no atoms block, skipping");
      return input;
    }
    const atoms = input.get("atoms");
    if (!viewAtomCoords(atoms)) {
      logger.warn("ComputeBonds: missing x/y/z or xu/yu/zu columns, skipping");
      return input;
    }
    if (this.criterion !== "distance" && !new AtomSpecies(atoms).has()) {
      logger.warn(
        `ComputeBonds: ${this.criterion} criterion needs atomic species, skipping`,
      );
      return input;
    }
    if (atoms.nRows < 2) return input;
    if (this.criterion === "pairs" && this.specs.length === 0) return input;
    // VESTA boundary mode 2: an A1 atom inside a drawing boundary keeps
    // the A2 partners across it, so its polyhedron is whole.
    const searched =
      this.criterion === "pairs" && isBoundaryCluster(input)
        ? withBoundaryPartners(input, ...this.windows())
        : input;
    const perception = this.perception();
    let output: Frame;
    try {
      output = perception.bondFrame(
        searched,
        true,
        this.criterion === "covalent" ? UNKNOWN_COVALENT_SPECIES : undefined,
        shouldDrawBox(searched.box),
      );
    } finally {
      perception.free();
      if (searched !== input) searched.free();
    }
    if (this.drawsPolyhedra) {
      // Ligand copies added past the input's rows are vertices only.
      context.outputs.polyhedra.set(
        this.id,
        this.polyhedraOf(output, atoms.nRows),
      );
    }
    return output;
  }

  /** Whether `frame`'s atoms carry the species the covalent and pairs criteria need. */
  static hasElementData(frame: Frame): boolean {
    return frame.has("atoms") && new AtomSpecies(frame.get("atoms")).has();
  }

  /** The pair specs as `withBoundaryPartners` / `pairWindows` arguments. */
  private windows(
    specs: readonly BondPairSpec[] = this.specs,
  ): [string[], string[], Float64Array, Float64Array] {
    return [
      specs.map((s) => s.a1),
      specs.map((s) => s.a2),
      Float64Array.from(specs, (s) => s.min),
      Float64Array.from(specs, (s) => s.max),
    ];
  }

  /**
   * The polyhedra of the `polyhedra` specs in `frame` (molrs
   * `coordinationPolyhedra`). Only rows below `centreRows` may be centres:
   * rows past it are ligand copies added outside a drawing boundary, which
   * serve as vertices but would draw cut polyhedra as centres. Wrapped
   * positions in a drawn cell are searched through its periodic axes.
   */
  private polyhedraOf(
    frame: Frame,
    centreRows: number,
  ): CoordinationPolyhedron[] {
    const atoms = frame.get("atoms");
    const coords = viewAtomCoords(atoms);
    if (!coords) return [];
    const n = atoms.nRows;
    // Copied before anything allocates in WASM: growing its memory detaches
    // the views.
    const xyz = new Float64Array(3 * n);
    for (let i = 0; i < n; i++) {
      xyz[3 * i] = coords.x[i];
      xyz[3 * i + 1] = coords.y[i];
      xyz[3 * i + 2] = coords.z[i];
    }
    const species = new AtomSpecies(atoms);
    const symbols = species.symbols().map(normalizeElement);
    const numbers = Uint8Array.from(species.atomicNumbers());
    const box = coords.columns.x === "x" ? frame.box : undefined;
    const args = [
      xyz,
      numbers,
      ...this.windows(this.specs.filter((s) => s.polyhedra)),
      Math.min(centreRows, n),
    ] as const;
    const found =
      box && shouldDrawBox(box)
        ? coordinationPolyhedraInCell(...args, box)
        : coordinationPolyhedra(...args);
    try {
      return Array.from({ length: found.count }, (_, k) => {
        const center = found.center(k);
        return {
          center,
          element: symbols[center],
          vertices: found.vertices(k),
          triangles: found.triangles(k),
          edges: found.edges(k),
        };
      });
    } finally {
      found.free();
    }
  }

  private perception(): BondPerception {
    const perception =
      this.criterion === "distance"
        ? BondPerception.distance(this.cutoff)
        : this.criterion === "covalent"
          ? BondPerception.covalent(this.tolerance)
          : BondPerception.pairWindows(...this.windows());
    perception.minDistance = this.minDistance;
    return perception;
  }
}
