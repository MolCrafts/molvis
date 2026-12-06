import { AtomSpecies } from "@molcrafts/molvis-core";
/**
 * Molecular surface — the envelope of a molecule, computed from its atoms.
 *
 * One modifier, several algorithms. The input contract is what defines the
 * modifier: **atoms in, surface out**. A step that needs a volumetric grid
 * from a CUBE/CHGCAR/XSF file is not this modifier — that is
 * {@link ../pipeline/draw_isosurface DrawIsosurfaceModifier}.
 *
 * | Algorithm  | Field                                       |
 * |------------|---------------------------------------------|
 * | `vdw`      | union of van der Waals balls                |
 * | `sas`      | solvent-accessible: balls grown by the probe|
 * | `ses`      | solvent-excluded (Connolly): probe rolled   |
 * | `gaussian` | molrs Gaussian density, meshed at an isovalue|
 * | `hull`     | convex envelope of the van der Waals spheres |
 * | `alpha`    | alpha shape: Delaunay tetrahedra smaller than α |
 *
 * The field algorithms produce a scalar field that is **positive inside**, so
 * the solvent modes mesh at 0 while `gaussian` meshes at its own isovalue;
 * hull and alpha shape emit triangles directly. Either way the output is one
 * {@link SurfaceMesh}, published for the paired
 * {@link ../pipeline/draw_surface Draw surface} step to paint.
 *
 * This modifier computes; it does not draw. Colour and opacity live on the
 * draw step, so restyling a surface never re-runs marching cubes — or, for
 * alpha shape, a Delaunay tetrahedralisation.
 *
 * The field domain is the atom AABB + pad with `pbc = false` by default,
 * never `frame.box`: depositing on the crystal cell folds ASU atoms into the
 * primary cell while Particles still draw at deposited Cartn — the "surface
 * wrapped, protein not" bug. See `.agents/skills/molvis-data-flow/SKILL.md`.
 *
 * A bulk cell (an amorphous polymer, a framework, a liquid) is the opposite
 * case: its surface must continue through the faces. The solvent family
 * takes `domain: "cell"` for that — the field is built on the periodic,
 * orthorhombic `frame.box`, meshed periodically, and (with `caps`) closed
 * where the faces cut the solid. Opt-in, so a molecule never gets it.
 *
 * With a selection scope, only the selected atoms build the surface.
 *
 * Does not mutate the pipeline frame, and never auto-attaches: a molecular
 * surface is opt-in Visualization.
 */

import type { Frame } from "@molcrafts/molvis-core/molrs";
import type {
  AtomInput,
  SurfaceCell,
  SurfaceReport,
} from "../algo/surface/molecular_surface_build";
import { buildSurfaceOnWorker } from "../algo/surface/surface_worker_client";
import { primaryPart } from "../algo/surface_mesh";
import { viewAtomCoords } from "../io/atom_coords";
import { DrawSurfaceModifier } from "../pipeline/draw_surface";
import {
  BaseModifier,
  type GeometryProducer,
  ModifierCapability,
} from "../pipeline/modifier";
import type { ParamValues } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { logger } from "../utils/logger";
import {
  type AlphaShapeParams,
  DEFAULT_ALPHA_PARAMS,
  DEFAULT_GAUSSIAN_PARAMS,
  DEFAULT_SOLVENT_PARAMS,
  type GaussianSurfaceParams,
  MOLECULAR_SURFACE_SCHEMA,
  type SolventSurfaceParams,
  type SurfaceAlgorithm,
} from "./molecular_surface_params";

export {
  type AlphaShapeParams,
  DEFAULT_ALPHA_PARAMS,
  DEFAULT_GAUSSIAN_PARAMS,
  DEFAULT_SOLVENT_PARAMS,
  type GaussianSurfaceParams,
  isMeshAlgorithm,
  type MeshAlgorithm,
  RADIUS_SETS,
  type RadiusSet,
  type SolventSurfaceParams,
  SURFACE_ALGORITHMS,
  SURFACE_COLORINGS,
  SURFACE_DOMAINS,
  SURFACE_PHASES,
  type SurfaceAlgorithm,
  type SurfaceColoring,
  type SurfaceDomain,
  type SurfacePhase,
} from "./molecular_surface_params";

export class MolecularSurfaceModifier
  extends BaseModifier
  implements GeometryProducer
{
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "molecular-surface";
  static readonly NAME = "Molecular surface";

  private _algorithm: SurfaceAlgorithm = "ses";
  private _solvent: SolventSurfaceParams = DEFAULT_SOLVENT_PARAMS;
  private _gaussian: GaussianSurfaceParams = DEFAULT_GAUSSIAN_PARAMS;
  private _alpha: AlphaShapeParams = DEFAULT_ALPHA_PARAMS;
  private _lastReport: SurfaceReport | null = null;

  constructor(id = "molecular-surface") {
    super(
      id,
      MolecularSurfaceModifier.NAME,
      new Set([
        ModifierCapability.ProducesGeometry,
        ModifierCapability.ConsumesSelection,
      ]),
    );
  }

  createDraw(): DrawSurfaceModifier {
    return new DrawSurfaceModifier("draw-surface", this.id);
  }

  get algorithm(): SurfaceAlgorithm {
    return this._algorithm;
  }
  get solventParams(): SolventSurfaceParams {
    return this._solvent;
  }
  get gaussianParams(): GaussianSurfaceParams {
    return this._gaussian;
  }
  get alphaParams(): AlphaShapeParams {
    return this._alpha;
  }
  /** What the last run actually did — grid shape, clamping, radius fallback. */
  get report(): SurfaceReport | null {
    return this._lastReport;
  }

  /**
   * Switching algorithm keeps every algorithm's own parameters, so flipping
   * back and forth is lossless.
   */
  setAlgorithm(algorithm: SurfaceAlgorithm): void {
    this._algorithm = algorithm;
  }

  setSolventParams(patch: Partial<SolventSurfaceParams>): void {
    this._solvent = { ...this._solvent, ...patch };
  }

  setGaussianParams(patch: Partial<GaussianSurfaceParams>): void {
    this._gaussian = { ...this._gaussian, ...patch };
  }

  setAlphaParams(patch: Partial<AlphaShapeParams>): void {
    this._alpha = { ...this._alpha, ...patch };
  }

  /**
   * Persisted across project save/load and backend state-sync, so a surface
   * saved as SES does not reload as the default algorithm.
   */
  readonly schema = MOLECULAR_SURFACE_SCHEMA;

  override params(): ParamValues {
    return {
      algorithm: this._algorithm,
      solvent: { ...this._solvent },
      gaussian: { ...this._gaussian },
      alpha: { ...this._alpha },
    };
  }

  protected override assignParams(values: ParamValues): void {
    this._algorithm = values.algorithm as SurfaceAlgorithm;
    this._solvent = { ...(values.solvent as SolventSurfaceParams) };
    this._gaussian = { ...(values.gaussian as GaussianSurfaceParams) };
    this._alpha = { ...(values.alpha as AlphaShapeParams) };
  }

  /** Surfaces are opt-in Visualization, never a default layer. */
  matches(_frame: Frame): boolean {
    return false;
  }

  isApplicable(frame: Frame): boolean {
    const atoms = frame.has("atoms") ? frame.get("atoms") : undefined;
    return atoms !== undefined && atoms.nRows > 0;
  }

  /**
   * Builds the surface on the shared compute worker, so marching cubes or a
   * Delaunay tetrahedralisation never blocks the UI; the pipeline's signal
   * cancels it.
   */
  async apply(input: Frame, ctx: PipelineContext): Promise<Frame> {
    const atoms = input.has("atoms") ? input.get("atoms") : undefined;
    if (!atoms || atoms.nRows === 0) return input;

    const coords = viewAtomCoords(atoms);
    if (!coords) {
      logger.warn("[Molecular surface] frame has no x/y/z columns; skip draw");
      return input;
    }
    // With a selection scope, only the selected atoms build the surface —
    // e.g. the polymer of a hydrated cell, its water drawn as particles.
    const picked = this.selectionScopeId
      ? ctx.currentSelection.getIndices().filter((i) => i < atoms.nRows)
      : null;
    const rows = picked ?? Array.from({ length: atoms.nRows }, (_, i) => i);
    // Copy before any further WASM call: the coord views are zero-copy into
    // linear memory and a later call may grow (and detach) that buffer.
    const positions = new Float64Array(rows.length * 3);
    rows.forEach((row, k) => {
      positions[3 * k] = coords.x[row];
      positions[3 * k + 1] = coords.y[row];
      positions[3 * k + 2] = coords.z[row];
    });
    const species = new AtomSpecies(atoms);
    const numbers = species.has()
      ? (() => {
          const all = species.atomicNumbers();
          return Uint8Array.from(rows, (row) => all[row]);
        })()
      : undefined;
    const atomInput: AtomInput = { positions, count: rows.length, numbers };
    if (atomInput.count === 0) {
      ctx.outputs.surfaces.set(this.id, []);
      return input;
    }

    const { mesh, report } = await buildSurfaceOnWorker(
      {
        algorithm: this._algorithm,
        solvent: this._solvent,
        gaussian: this._gaussian,
        alpha: this._alpha,
        atoms: atomInput,
        box: this._solvent.domain === "cell" ? surfaceCellOf(input) : null,
      },
      ctx.signal,
    );
    this._lastReport = report;
    ctx.outputs.surfaces.set(this.id, mesh ? primaryPart(mesh) : []);
    return input;
  }
}

/**
 * The frame's cell as plain arrays, or `null` without one. `frame.box` is a
 * getter clone, freed here with its arrays.
 */
function surfaceCellOf(frame: Frame): SurfaceCell | null {
  const box = frame.box;
  if (!box) return null;
  const h = box.h();
  const origin = box.origin();
  try {
    const pbc = box.pbc();
    return {
      h: h.toCopy(),
      origin: origin.toCopy(),
      pbc: [pbc[0], pbc[1], pbc[2]],
    };
  } finally {
    h.free();
    origin.free();
    box.free();
  }
}
