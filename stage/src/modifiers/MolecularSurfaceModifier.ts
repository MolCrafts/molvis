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

import {
  alphaShape,
  atomRadii,
  Box,
  Cell,
  cellCaps,
  type Frame,
  GaussianDensity,
  type GaussianDensityResult,
  gradientNormals,
  hullSurface,
  labelPores,
  SurfaceMesh as MolrsSurfaceMesh,
  majorityClasses,
  marchingCubes,
  type SolventField,
  SolventSurface,
  VoxelGrid,
  vertexPores,
} from "@molcrafts/molvis-core/molrs";
import {
  primaryPart,
  type SurfaceMesh,
  surfaceMeshOf,
} from "../algo/surface_mesh";
import { viewAtomCoords } from "../io/atom_coords";
import { DrawSurfaceModifier } from "../pipeline/draw_surface";
import {
  BaseModifier,
  type GeometryProducer,
  ModifierCapability,
} from "../pipeline/modifier";
import type { PipelineContext } from "../pipeline/types";
import { type ProjectParams, readEnum, readNumber } from "../project/params";
import { logger } from "../utils/logger";

export const SURFACE_ALGORITHMS = [
  "vdw",
  "sas",
  "ses",
  "gaussian",
  "hull",
  "alpha",
] as const;

export type SurfaceAlgorithm = (typeof SURFACE_ALGORITHMS)[number];

/** Algorithms that emit triangles directly, with no grid in between. */
export type MeshAlgorithm = "hull" | "alpha";

export function isMeshAlgorithm(
  algorithm: SurfaceAlgorithm,
): algorithm is MeshAlgorithm {
  return algorithm === "hull" || algorithm === "alpha";
}

/** The per-element radius tables molrs `SolventSurface` offers. */
export const RADIUS_SETS = ["tkatchenko", "bondi"] as const;
export type RadiusSet = (typeof RADIUS_SETS)[number];

/** The solvent family: van der Waals, solvent-accessible, solvent-excluded. */
type SolventSurfaceMode = "vdw" | "sas" | "ses";

export const SURFACE_DOMAINS = ["atoms", "cell"] as const;

/**
 * Where a solvent-family field lives: `atoms` — the atom AABB, closed
 * around a molecule; `cell` — the periodic orthorhombic `frame.box`, for a
 * bulk material whose surface runs through the faces.
 */
export type SurfaceDomain = (typeof SURFACE_DOMAINS)[number];

/**
 * Which side of a cell-domain envelope is meshed: the material (`solid`,
 * the default) or the space a probe of `probeRadius` can occupy (`void`).
 * The void is the pore figure: the polymer is left out and the pores are
 * drawn as closed bodies, capped where the cell faces cut them.
 */
export const SURFACE_PHASES = ["solid", "void"] as const;
export type SurfacePhase = (typeof SURFACE_PHASES)[number];

/**
 * How a void surface is painted: one color, or by whether a pore spans the
 * cell — a pore that a probe centre can follow through the cell (a channel,
 * sheet or network: spanning dimension ≥ 1) in the draw step's `color`, a
 * closed cavity in its `secondaryColor`. Pores are the connected parts of
 * the probe-centre region, found with the cell's periodicity, so one that
 * crosses a face is one pore.
 */
export const SURFACE_COLORINGS = ["uniform", "spanning"] as const;
export type SurfaceColoring = (typeof SURFACE_COLORINGS)[number];

/** Shared by `vdw` / `sas` / `ses`; `vdw` ignores `probeRadius`. */
export interface SolventSurfaceParams {
  /** Voxel spacing, Å. */
  readonly resolution: number;
  /** Solvent probe radius, Å. 1.4 is water. */
  readonly probeRadius: number;
  /** Multiplier on tabulated van der Waals radii. */
  readonly radiusScale: number;
  /** Radius table: Spacefill's (`tkatchenko`) or `bondi`. */
  readonly radiusSet: RadiusSet;
  readonly domain: SurfaceDomain;
  /** With `domain: "cell"`, close the solid where the faces cut it. */
  readonly caps: boolean;
  /** With `domain: "cell"`, mesh the material or the probe-occupiable void. */
  readonly phase: SurfacePhase;
  /** With `phase: "void"`, paint uniformly or by connected pore. */
  readonly colorBy: SurfaceColoring;
}

export interface GaussianSurfaceParams {
  /** Voxel spacing, Å. */
  readonly resolution: number;
  /** Gaussian kernel width, Å. */
  readonly sigma: number;
  /** Kernel truncation radius, Å. `null` lets molrs choose. */
  readonly cutoff: number | null;
  /**
   * Level set to mesh. `null` picks a tenth of the peak on each run.
   *
   * A compute parameter, not a style one: moving it moves the geometry. The
   * solvent and geometric algorithms have no equivalent — their surface is
   * defined by radii, not by a threshold.
   */
  readonly isovalue: number | null;
}

export const DEFAULT_SOLVENT_PARAMS: SolventSurfaceParams = {
  resolution: 0.5,
  probeRadius: 1.4,
  radiusScale: 1,
  radiusSet: "tkatchenko",
  domain: "atoms",
  caps: true,
  phase: "solid",
  colorBy: "uniform",
};

export interface AlphaShapeParams {
  /** Probe sphere radius α, Å. Tetrahedra smaller than this are solid. */
  readonly probeRadius: number;
  /** Smoothing passes over the extracted surface. 0 leaves raw facets. */
  readonly smoothing: number;
}

/**
 * Delaunay runs on the main thread and costs about 2.8 s at this size on a
 * current laptop, rising steeply after; past it the freeze reads as a hang.
 * Measured on a uniform random cloud at protein density.
 */
export const MAX_ALPHA_SHAPE_ATOMS = 20_000;

export const DEFAULT_ALPHA_PARAMS: AlphaShapeParams = {
  probeRadius: 3,
  smoothing: 2,
};

export const DEFAULT_GAUSSIAN_PARAMS: GaussianSurfaceParams = {
  resolution: 0.5,
  sigma: 1,
  cutoff: null,
  isovalue: null,
};

/** What a builder hands back for meshing. */
/** A scalar field on its grid; the grid is owned and freed by the caller. */
interface SurfaceField {
  grid: VoxelGrid;
  values: Float64Array;
  isovalue: number;
  /** A void surface's solid field (positive inside the material). */
  solidValues?: Float64Array;
  /** A void surface's probe-centre field (≤ 0 where a centre fits). */
  centres?: Float64Array;
}

interface AtomInput {
  /** Interleaved xyz, Å. */
  positions: Float64Array;
  count: number;
  /** Atomic numbers, 0 for an unknown species; absent without species. */
  numbers?: Uint8Array;
}

export class MolecularSurfaceModifier
  extends BaseModifier
  implements GeometryProducer
{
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
   * Persisted across project save/load and backend state-sync. Without this
   * the modifier would rebuild from the registry defaults, so a surface saved
   * as SES would reload as the default algorithm — see
   * {@link ../project/params}.
   */
  toProjectParams(): ProjectParams {
    return {
      algorithm: this._algorithm,
      solvent: { ...this._solvent },
      gaussian: { ...this._gaussian },
      alpha: { ...this._alpha },
    };
  }

  fromProjectParams(params: ProjectParams): void {
    this._algorithm = readEnum(
      params.algorithm,
      SURFACE_ALGORITHMS,
      this._algorithm,
    );

    const solvent = asRecord(params.solvent);
    this._solvent = {
      resolution: readNumber(solvent.resolution, this._solvent.resolution),
      probeRadius: readNumber(solvent.probeRadius, this._solvent.probeRadius),
      radiusScale: readNumber(solvent.radiusScale, this._solvent.radiusScale),
      radiusSet: readEnum(
        solvent.radiusSet,
        RADIUS_SETS,
        this._solvent.radiusSet,
      ),
      domain: readEnum(solvent.domain, SURFACE_DOMAINS, this._solvent.domain),
      caps:
        typeof solvent.caps === "boolean" ? solvent.caps : this._solvent.caps,
      phase: readEnum(solvent.phase, SURFACE_PHASES, this._solvent.phase),
      colorBy: readEnum(
        solvent.colorBy,
        SURFACE_COLORINGS,
        this._solvent.colorBy,
      ),
    };

    const gaussian = asRecord(params.gaussian);
    this._gaussian = {
      resolution: readNumber(gaussian.resolution, this._gaussian.resolution),
      sigma: readNumber(gaussian.sigma, this._gaussian.sigma),
      cutoff:
        typeof gaussian.cutoff === "number" && Number.isFinite(gaussian.cutoff)
          ? gaussian.cutoff
          : null,
      // null is meaningful: it means "keep picking automatically".
      isovalue:
        typeof gaussian.isovalue === "number" &&
        Number.isFinite(gaussian.isovalue)
          ? gaussian.isovalue
          : null,
    };

    const alpha = asRecord(params.alpha);
    this._alpha = {
      probeRadius: readNumber(alpha.probeRadius, this._alpha.probeRadius),
      smoothing: readNumber(alpha.smoothing, this._alpha.smoothing),
    };
  }

  /** Surfaces are opt-in Visualization, never a default layer. */
  matches(_frame: Frame): boolean {
    return false;
  }

  isApplicable(frame: Frame): boolean {
    const atoms = frame.has("atoms") ? frame.get("atoms") : undefined;
    return atoms !== undefined && atoms.nRows > 0;
  }

  apply(input: Frame, ctx: PipelineContext): Frame {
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
      ctx.surfaces.set(this.id, []);
      return input;
    }

    const algorithm = this._algorithm;
    try {
      const mesh = isMeshAlgorithm(algorithm)
        ? this.buildMeshAlgorithm(algorithm, atomInput)
        : this.buildFieldMesh(algorithm, atomInput, input);
      ctx.surfaces.set(this.id, mesh ? primaryPart(mesh) : []);
    } catch (err) {
      this._lastReport = { ...EMPTY_REPORT, degenerate: true };
      logger.warn("[Molecular surface] compute failed", err as Error);
      ctx.surfaces.set(this.id, []);
    }
    return input;
  }

  /**
   * Field algorithms mesh their own level set. Marching cubes runs here
   * rather than in the renderer so that every algorithm hands the draw step
   * the same thing — triangles — whatever it did upstream.
   */
  private buildFieldMesh(
    algorithm: Exclude<SurfaceAlgorithm, MeshAlgorithm>,
    atoms: AtomInput,
    frame: Frame,
  ): SurfaceMesh | null {
    const field =
      algorithm === "gaussian"
        ? this.buildGaussianField(atoms)
        : this.buildSolventField(atoms, algorithm, frame);
    if (!field) return null;
    const { grid } = field;
    try {
      // An atom-AABB grid is free, where a boundary-wrapping pass would seam
      // the surface across empty space; a cell grid wraps.
      const mesh = marchingCubes(
        field.values,
        grid.shape,
        grid.cell(),
        grid.origin,
        field.isovalue,
        grid.periodic,
      );
      if (!grid.periodic) {
        try {
          return surfaceMeshOf(mesh);
        } finally {
          mesh.free();
        }
      }
      return this.finishCellMesh(mesh, field);
    } finally {
      grid.free();
    }
  }

  /**
   * On a cell: smooth normals from the field, caps on the cut faces, and —
   * for a void surface painted by pore — the pore labels and their report.
   * Takes ownership of `mesh`.
   */
  private finishCellMesh(
    mesh: MolrsSurfaceMesh,
    field: SurfaceField,
  ): SurfaceMesh {
    const { grid } = field;
    mesh.setNormals(gradientNormals(mesh, grid, field.values));
    let merged = mesh;
    if (this._solvent.caps) {
      const caps = cellCaps(grid, field.values, field.isovalue);
      if (!caps.isEmpty) {
        merged = MolrsSurfaceMesh.merge(mesh, caps);
        mesh.free();
      }
      caps.free();
    }
    try {
      if (field.solidValues && field.centres) {
        this.paintPores(merged, field, field.solidValues, field.centres);
      }
      return surfaceMeshOf(merged);
    } finally {
      merged.free();
    }
  }

  /**
   * Pores are the connected parts of the probe-centre region: a probe gets
   * through where its centre can. Their volumes are centre volumes (Zeo++'s
   * accessible volume); the swept void is reported beside them. With
   * `colorBy: "spanning"`, classes paint spanning pores apart from cavities.
   */
  private paintPores(
    mesh: MolrsSurfaceMesh,
    field: SurfaceField,
    solidValues: Float64Array,
    centres: Float64Array,
  ): void {
    const { grid } = field;
    const pores = labelPores(grid, centres, 0);
    const volumes = pores.volumes();
    const dimensions = pores.dimensions();
    const labels = pores.labels();
    const accessibleFraction = pores.voidFraction;
    pores.free();

    let swept = 0;
    for (const v of solidValues) if (v <= 0) swept++;
    const steps = grid.steps;
    const cellVolume = grid.voxelCount * steps[0] * steps[1] * steps[2];
    const accessible = volumes.reduce((sum, v) => sum + v, 0);
    const largest = volumes.length > 0 ? volumes[0] : 0;
    let spanning = 0;
    volumes.forEach((v, p) => {
      if (dimensions[p] > 0) spanning += v;
    });
    this._lastReport = {
      ...(this._lastReport ?? EMPTY_REPORT),
      pores: {
        probeRadius: this._solvent.probeRadius,
        voidFraction: swept / grid.voxelCount,
        accessibleFraction,
        count: volumes.length,
        largestVolumeFraction: largest / cellVolume,
        largestShareOfAccessible: accessible > 0 ? largest / accessible : 0,
        largestDimension: dimensions.length > 0 ? dimensions[0] : 0,
        spanningVolumeFraction: spanning / cellVolume,
      },
    };
    if (this._solvent.colorBy !== "spanning") return;
    const owner = vertexPores(
      mesh,
      grid,
      field.values,
      labels,
      this._solvent.probeRadius,
    );
    const raw = Int8Array.from(owner, (p) =>
      p < 0 ? -1 : dimensions[p] > 0 ? 0 : 1,
    );
    mesh.setClasses(majorityClasses(mesh, raw, PORE_SMOOTHING_A));
  }

  private buildMeshAlgorithm(
    algorithm: MeshAlgorithm,
    atoms: AtomInput,
  ): SurfaceMesh | null {
    return algorithm === "alpha"
      ? this.buildAlphaShape(atoms)
      : this.buildHull(atoms);
  }

  private buildAlphaShape(atoms: AtomInput): SurfaceMesh | null {
    if (atoms.count > MAX_ALPHA_SHAPE_ATOMS) {
      this._lastReport = {
        ...EMPTY_REPORT,
        degenerate: true,
        triangleCount: 0,
        tooManyAtoms: atoms.count,
      };
      logger.warn(
        `[Molecular surface] alpha shape needs a Delaunay tetrahedralisation; ${atoms.count} atoms exceeds the ${MAX_ALPHA_SHAPE_ATOMS} limit`,
      );
      return null;
    }
    const shape = alphaShape(
      atoms.positions,
      this._alpha.probeRadius,
      Math.max(0, Math.floor(this._alpha.smoothing)),
    );
    const mesh = shape.mesh();
    shape.free();
    return this.reportMesh(
      mesh,
      false,
      "no tetrahedron survived the alpha filter; raise the probe radius",
    );
  }

  private buildHull(atoms: AtomInput): SurfaceMesh | null {
    const numbers = atoms.numbers ?? new Uint8Array(atoms.count);
    const radii = atomRadii(numbers, "tkatchenko", this._solvent.radiusScale);
    return this.reportMesh(
      hullSurface(atoms.positions, radii),
      numbers.includes(0),
      "atoms do not span a volume; convex hull has nothing to enclose",
    );
  }

  /** Report a point-set mesh and take it out of WASM; `null` when empty. */
  private reportMesh(
    mesh: MolrsSurfaceMesh,
    usedFallbackRadius: boolean,
    emptyWarning: string,
  ): SurfaceMesh | null {
    try {
      this._lastReport = {
        ...EMPTY_REPORT,
        usedFallbackRadius,
        degenerate: mesh.isEmpty,
        triangleCount: mesh.triangleCount,
      };
      if (mesh.isEmpty) {
        logger.warn(`[Molecular surface] ${emptyWarning}`);
        return null;
      }
      return surfaceMeshOf(mesh);
    } finally {
      mesh.free();
    }
  }

  private buildSolventField(
    atoms: AtomInput,
    mode: SolventSurfaceMode,
    frame: Frame,
  ): SurfaceField | null {
    const onCell = this._solvent.domain === "cell";
    const box = onCell ? frame.box : undefined;
    if (onCell && !box) {
      this._lastReport = { ...EMPTY_REPORT, degenerate: true };
      logger.warn(
        '[Molecular surface] domain "cell" needs a periodic orthorhombic box: the frame has no box',
      );
      return null;
    }
    const surface = new SolventSurface(
      mode,
      this._solvent.resolution,
      this._solvent.probeRadius,
      this._solvent.radiusScale,
      this._solvent.radiusSet,
    );
    let field: SolventField;
    try {
      field = box
        ? surface.computeOnCell(atoms.positions, atoms.numbers, box)
        : surface.compute(atoms.positions, atoms.numbers);
    } finally {
      surface.free();
      box?.free();
    }
    try {
      return this.readSolventField(field);
    } finally {
      field.free();
    }
  }

  private readSolventField(field: SolventField): SurfaceField {
    const missing = field.missingRadii();
    if (missing.length > 0) {
      logger.warn(
        `[Molecular surface] no ${this._solvent.radiusSet} radius for ${missing.join(", ")}; used the Spacefill radius`,
      );
    }
    const grid = field.grid;
    const values = field.values();
    this._lastReport = {
      ...EMPTY_REPORT,
      shape: shapeOf(grid),
      spacing: grid.spacing,
      resolutionClamped: grid.clamped,
      usedFallbackRadius: field.usedFallbackRadius,
    };
    const voidPhase = grid.periodic && this._solvent.phase === "void";
    return {
      grid,
      values: voidPhase ? values.map((v) => -v) : values,
      // The solvent envelopes are defined by their radii, not by a threshold.
      isovalue: field.isovalue,
      solidValues: voidPhase ? values : undefined,
      centres: voidPhase ? field.centres() : undefined,
    };
  }

  private buildGaussianField(atoms: AtomInput): SurfaceField | null {
    const { resolution, sigma, cutoff } = this._gaussian;
    const grid = VoxelGrid.around(
      atoms.positions,
      Math.max(3 * sigma, cutoff ?? 0, 1),
      resolution,
    );

    let density: GaussianDensity | null = null;
    let handle: GaussianDensityResult | null = null;
    let simbox: Box | null = null;
    let field: SurfaceField | null = null;
    try {
      // Same atom positions as Particles, on a non-periodic grid so the
      // kernel never folds contributions into the crystal cell.
      simbox = new Box(Cell.matrix(grid.cell()), grid.origin, [
        false,
        false,
        false,
      ]);
      density = new GaussianDensity(grid.shape, sigma, cutoff ?? undefined);
      handle = density.compute({ positions: atoms.positions, simbox });
      const values = readGrid3(handle.toJSON());
      if (!values) {
        logger.warn(
          "[Molecular surface] unexpected density payload; skip draw",
        );
        return null;
      }
      this._lastReport = {
        ...EMPTY_REPORT,
        shape: shapeOf(grid),
        spacing: grid.spacing,
        resolutionClamped: grid.clamped,
      };
      const isovalue = this._gaussian.isovalue ?? autoIsovalue(values.data);
      field = { grid, values: values.data, isovalue };
      return field;
    } finally {
      if (!field) grid.free();
      handle?.free();
      density?.free();
      simbox?.free();
    }
  }
}

function shapeOf(grid: VoxelGrid): [number, number, number] {
  const [nx, ny, nz] = grid.shape;
  return [nx, ny, nz];
}

/** What the last run did, for the panel's derived caption and alerts. */
export interface SurfaceReport {
  /** Grid shape, or `null` for the algorithms that never build a grid. */
  shape: [number, number, number] | null;
  /** Voxel spacing in Å, or `null` when there is no grid. */
  spacing: number | null;
  resolutionClamped: boolean;
  usedFallbackRadius: boolean;
  /** True when the atoms could not span a volume, so nothing was drawn. */
  degenerate: boolean;
  /** Triangles drawn, for the algorithms that report a mesh directly. */
  triangleCount: number | null;
  /** Atom count when the run was refused for being too large; else null. */
  tooManyAtoms: number | null;
  /** Pores of a void surface on a cell; absent otherwise. */
  pores?: PoreReport;
}

/** The connected pores a void surface found (fractions are of the cell). */
export interface PoreReport {
  /** Probe radius the void was built for, Å. */
  probeRadius: number;
  /** Volume the probe can sweep (the drawn void) / cell volume. */
  voidFraction: number;
  /** Volume where a probe centre fits / cell volume (Zeo++'s accessible volume). */
  accessibleFraction: number;
  /** Connected pores of the centre region, counted with the cell's periodicity. */
  count: number;
  /** Largest pore's centre volume / cell volume. */
  largestVolumeFraction: number;
  /** Largest pore's centre volume / all centre volume. */
  largestShareOfAccessible: number;
  /** Largest pore's spanning dimension: 0 closed, 1 channel, 2 sheet, 3 network. */
  largestDimension: number;
  /** Volume of every pore that spans the cell in ≥ 1 direction / cell volume. */
  spanningVolumeFraction: number;
}

const EMPTY_REPORT: SurfaceReport = {
  shape: null,
  spacing: null,
  resolutionClamped: false,
  usedFallbackRadius: false,
  degenerate: false,
  triangleCount: null,
  tooManyAtoms: null,
};

/**
 * Radius, Å, of the majority vote that cleans pore classes on a void surface:
 * small enough to keep a real pocket beside a channel, large enough to drop
 * the specks grid rounding leaves where two pores' swept spheres meet.
 */
const PORE_SMOOTHING_A = 0.6;

interface Grid3 {
  data: Float64Array;
  shape: [number, number, number];
}

/**
 * Validate `GaussianDensityResult.toJSON()`: its `density` field is the
 * `nx × ny × nz` grid as `{ dim, data }`.
 */
function readGrid3(raw: unknown): Grid3 | null {
  if (!raw || typeof raw !== "object") return null;
  const density = (raw as { density?: { dim?: unknown; data?: unknown } })
    .density;
  if (!density || typeof density !== "object") return null;
  const { dim, data } = density;
  if (!Array.isArray(dim) || dim.length !== 3) return null;
  if (!Array.isArray(data) && !ArrayBuffer.isView(data)) return null;
  return {
    data: Float64Array.from(data as ArrayLike<number>),
    shape: dim as [number, number, number],
  };
}

/** A tenth of the peak: dense enough to read as a molecule, not a blob. */
function autoIsovalue(data: Float64Array): number {
  let maxAbs = 0;
  for (let i = 0; i < data.length; i++) {
    const a = Math.abs(data[i]);
    if (a > maxAbs) maxAbs = a;
  }
  return maxAbs > 0 ? maxAbs * 0.1 : 0.05;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}
