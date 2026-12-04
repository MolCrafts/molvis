import { AtomSpecies } from "@molcrafts/molvis-core";
import type { Frame } from "@molcrafts/molvis-core/molrs";
import { type BondPairSpec, parseBondPairSpecs } from "../algo/bond_pairs";
import {
  isBoundaryCluster,
  withBoundaryLigands,
} from "../algo/boundary_ligands";
import { findCoordinationPolyhedra } from "../algo/coord_polyhedra";
import { type BondCriterion, PerceiveBonds } from "../algo/perceive_bonds";
import { viewAtomCoords } from "../io/atom_coords";
import { DrawBondModifier } from "../pipeline/draw_bond";
import {
  BaseModifier,
  type GeometryProducer,
  ModifierCapability,
  type SharedDrawUser,
} from "../pipeline/modifier";
import type { PipelineContext } from "../pipeline/types";
import {
  type ProjectParams,
  type ProjectParamsCarrier,
  readEnum,
  readNumber,
} from "../project/params";
import { logger } from "../utils/logger";
import { CoordinationPolyhedraModifier } from "./CoordinationPolyhedraModifier";

export type { BondPairSpec } from "../algo/bond_pairs";
export type { BondCriterion } from "../algo/perceive_bonds";

const CRITERIA = ["covalent", "distance", "pairs"] as const;

/**
 * Pipeline wrapper around {@link PerceiveBonds}.
 *
 * - `"distance"`: two atoms bond when `minDistance <= d <= cutoff`
 * - `"covalent"`: `d <= (r_i + r_j) * tolerance`
 * - `"pairs"`: VESTA's "Search A2 bonded to A1" — an A1–A2 pair bonds when
 *   `min <= d <= max` of its {@link BondPairSpec}; across the cell by
 *   minimum image when the frame has a real cell — or, in a cell thinner
 *   than twice the longest window, one bond row per lattice image the pair
 *   bonds through (`image_a/b/c` columns). On a `Boundary` cluster
 *   it first adds the A2 partners outside the boundary of every A1 atom
 *   inside it (VESTA boundary mode 2), so no polyhedron is cut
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
  implements GeometryProducer, SharedDrawUser, ProjectParamsCarrier
{
  private readonly job = new PerceiveBonds();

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

  get criterion(): BondCriterion {
    return this.job.criterion;
  }
  set criterion(v: BondCriterion) {
    this.job.criterion = v;
  }

  get cutoff(): number {
    return this.job.cutoff;
  }
  set cutoff(v: number) {
    this.job.cutoff = v;
  }

  get tolerance(): number {
    return this.job.tolerance;
  }
  set tolerance(v: number) {
    this.job.tolerance = v;
  }

  get minDistance(): number {
    return this.job.minDistance;
  }
  set minDistance(v: number) {
    this.job.minDistance = v;
  }

  /** Element-pair windows of the `pairs` criterion (copies). */
  get pairs(): readonly BondPairSpec[] {
    return this.job.pairs.map((spec) => ({ ...spec }));
  }
  set pairs(specs: readonly BondPairSpec[]) {
    this.job.pairs = specs.map((spec) => ({ ...spec }));
  }

  /** Whether a pair spec asks for coordination polyhedra. */
  get drawsPolyhedra(): boolean {
    return (
      this.job.criterion === "pairs" && this.job.pairs.some((s) => s.polyhedra)
    );
  }

  getCacheKey(): string {
    return `${super.getCacheKey()}:${this.job.criterion}:${this.job.cutoff}:${this.job.tolerance}:${this.job.minDistance}:${JSON.stringify(this.job.pairs)}`;
  }

  toProjectParams(): ProjectParams {
    return {
      criterion: this.job.criterion,
      cutoff: this.job.cutoff,
      tolerance: this.job.tolerance,
      minDistance: this.job.minDistance,
      pairs: this.pairs.map((spec) => ({ ...spec })),
    };
  }

  /**
   * Restore from a saved record or an RPC patch. Unknown or invalid scalars
   * keep their value; a refused pair spec is dropped and logged, and the
   * record {@link toProjectParams} returns shows which specs were accepted.
   */
  fromProjectParams(params: ProjectParams): void {
    this.job.criterion = readEnum(params.criterion, CRITERIA, this.criterion);
    this.job.cutoff = readPositive(params.cutoff, this.job.cutoff);
    this.job.tolerance = readPositive(params.tolerance, this.job.tolerance);
    const minDistance = readNumber(params.minDistance, this.job.minDistance);
    if (minDistance >= 0) this.job.minDistance = minDistance;
    // Only a list replaces the specs; anything else (a malformed patch such
    // as `{pairs: {a1: "Zr"}}`) keeps them, as every other invalid field does.
    if (Array.isArray(params.pairs)) {
      const { specs, rejected } = parseBondPairSpecs(params.pairs);
      for (const reason of rejected) {
        logger.warn(`Create bonds: ignored ${reason}`);
      }
      this.job.pairs = specs;
    } else if (params.pairs !== undefined) {
      logger.warn(
        `Create bonds: ignored pairs ${JSON.stringify(params.pairs)}: must be a list of {a1, a2, min, max}`,
      );
    }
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
    if (this.job.criterion !== "distance" && !new AtomSpecies(atoms).has()) {
      logger.warn(
        `ComputeBonds: ${this.job.criterion} criterion needs atomic species, skipping`,
      );
      return input;
    }
    // VESTA boundary mode 2: an A1 atom inside a drawing boundary keeps
    // the A2 partners across it, so its polyhedron is whole.
    const searched =
      this.job.criterion === "pairs" && isBoundaryCluster(input)
        ? withBoundaryLigands(input, this.job.pairs)
        : input;
    const output = this.job.apply(searched);
    if (this.drawsPolyhedra) {
      // Ligand copies added past the input's rows are vertices only.
      context.polyhedra.set(
        this.id,
        findCoordinationPolyhedra(output, this.job.pairs, atoms.nRows),
      );
    }
    return output;
  }

  /** Whether `frame` has the string `element` column covalent mode needs. */
  static hasElementData(frame: Frame): boolean {
    return PerceiveBonds.hasElementData(frame);
  }

  /**
   * Standalone force-field preflight (no pipeline). Prefer
   * {@link PerceiveBonds.forForceField} from worker code so the compute
   * graph does not import this modifier.
   */
  static perceiveForForceField(input: Frame): Frame {
    return PerceiveBonds.forForceField(input);
  }
}

function readPositive(value: unknown, fallback: number): number {
  const n = readNumber(value, fallback);
  return n > 0 ? n : fallback;
}
