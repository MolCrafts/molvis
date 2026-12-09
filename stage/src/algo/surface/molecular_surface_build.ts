/**
 * Molecular surface construction, free of the pipeline: atoms and the
 * algorithm's parameters in, one surface mesh and a report out. The
 * modifier runs it on the shared compute worker; the worker and any
 * main-thread caller run the same code.
 *
 * See {@link ../../modifiers/MolecularSurfaceModifier} for the algorithms.
 */

import {
  alphaShape,
  atomRadii,
  Box,
  Cell,
  cellCaps,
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
  type AlphaShapeParams,
  type GaussianSurfaceParams,
  isMeshAlgorithm,
  type MeshAlgorithm,
  type SolventSurfaceParams,
  type SurfaceAlgorithm,
} from "../../modifiers/molecular_surface_params";
import { logger } from "../../utils/logger";
import { type SurfaceMesh, surfaceMeshOf } from "../surface_mesh";

/** The solvent family: van der Waals, solvent-accessible, solvent-excluded. */
type SolventSurfaceMode = "vdw" | "sas" | "ses";

/**
 * Delaunay costs about 2.8 s at this size on a current laptop, rising
 * steeply after; past it a run that holds the compute worker reads as a
 * hang. Measured on a uniform random cloud at protein density.
 */
export const MAX_ALPHA_SHAPE_ATOMS = 20_000;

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

export interface AtomInput {
  /** Interleaved xyz, Å. */
  positions: Float64Array;
  count: number;
  /** Atomic numbers, 0 for an unknown species; absent without species. */
  numbers?: Uint8Array;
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

/** A periodic cell as plain arrays: `h` row-major like `Box.h()`. */
export interface SurfaceCell {
  readonly h: Float64Array;
  readonly origin: Float64Array;
  readonly pbc: [boolean, boolean, boolean];
}

/** Everything one surface needs; plain data, so it crosses to a worker. */
export interface SurfaceJob {
  readonly algorithm: SurfaceAlgorithm;
  readonly solvent: SolventSurfaceParams;
  readonly gaussian: GaussianSurfaceParams;
  readonly alpha: AlphaShapeParams;
  readonly atoms: AtomInput;
  /** The frame's cell, for the solvent family's `domain: "cell"`. */
  readonly box: SurfaceCell | null;
}

export interface SurfaceBuild {
  readonly mesh: SurfaceMesh | null;
  readonly report: SurfaceReport | null;
}

/** Build the surface `job` describes; a failure is a degenerate report. */
export function buildMolecularSurface(job: SurfaceJob): SurfaceBuild {
  const builder = new SurfaceBuilder(job);
  try {
    const { algorithm } = job;
    const mesh = isMeshAlgorithm(algorithm)
      ? builder.buildMeshAlgorithm(algorithm, job.atoms)
      : builder.buildFieldMesh(algorithm, job.atoms);
    return { mesh, report: builder.report };
  } catch (err) {
    logger.warn("[Molecular surface] compute failed", err as Error);
    return { mesh: null, report: { ...EMPTY_REPORT, degenerate: true } };
  }
}

/** One build: the job, and the report its steps fill in. */
class SurfaceBuilder {
  report: SurfaceReport | null = null;

  constructor(private readonly job: SurfaceJob) {}

  /**
   * Field algorithms mesh their own level set. Marching cubes runs here
   * rather than in the renderer so that every algorithm hands the draw step
   * the same thing — triangles — whatever it did upstream.
   */
  buildFieldMesh(
    algorithm: Exclude<SurfaceAlgorithm, MeshAlgorithm>,
    atoms: AtomInput,
  ): SurfaceMesh | null {
    const field =
      algorithm === "gaussian"
        ? this.buildGaussianField(atoms)
        : this.buildSolventField(atoms, algorithm);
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
    if (this.job.solvent.caps) {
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
    this.report = {
      ...(this.report ?? EMPTY_REPORT),
      pores: {
        probeRadius: this.job.solvent.probeRadius,
        voidFraction: swept / grid.voxelCount,
        accessibleFraction,
        count: volumes.length,
        largestVolumeFraction: largest / cellVolume,
        largestShareOfAccessible: accessible > 0 ? largest / accessible : 0,
        largestDimension: dimensions.length > 0 ? dimensions[0] : 0,
        spanningVolumeFraction: spanning / cellVolume,
      },
    };
    if (this.job.solvent.colorBy !== "spanning") return;
    const owner = vertexPores(
      mesh,
      grid,
      field.values,
      labels,
      this.job.solvent.probeRadius,
    );
    const raw = Int8Array.from(owner, (p) =>
      p < 0 ? -1 : dimensions[p] > 0 ? 0 : 1,
    );
    mesh.setClasses(majorityClasses(mesh, raw, PORE_SMOOTHING_A));
  }

  buildMeshAlgorithm(
    algorithm: MeshAlgorithm,
    atoms: AtomInput,
  ): SurfaceMesh | null {
    return algorithm === "alpha"
      ? this.buildAlphaShape(atoms)
      : this.buildHull(atoms);
  }

  private buildAlphaShape(atoms: AtomInput): SurfaceMesh | null {
    if (atoms.count > MAX_ALPHA_SHAPE_ATOMS) {
      this.report = {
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
      this.job.alpha.probeRadius,
      Math.max(0, Math.floor(this.job.alpha.smoothing)),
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
    const radii = atomRadii(
      numbers,
      "tkatchenko",
      this.job.solvent.radiusScale,
    );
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
      this.report = {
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
  ): SurfaceField | null {
    const onCell = this.job.solvent.domain === "cell";
    const cell = onCell ? this.job.box : null;
    const box = cell
      ? new Box(Cell.matrix(cell.h), cell.origin, cell.pbc)
      : undefined;
    if (onCell && !box) {
      this.report = { ...EMPTY_REPORT, degenerate: true };
      logger.warn(
        '[Molecular surface] domain "cell" needs a periodic orthorhombic box: the frame has no box',
      );
      return null;
    }
    const surface = new SolventSurface(
      mode,
      this.job.solvent.resolution,
      this.job.solvent.probeRadius,
      this.job.solvent.radiusScale,
      this.job.solvent.radiusSet,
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
        `[Molecular surface] no ${this.job.solvent.radiusSet} radius for ${missing.join(", ")}; used the Spacefill radius`,
      );
    }
    const grid = field.grid;
    const values = field.values();
    this.report = {
      ...EMPTY_REPORT,
      shape: shapeOf(grid),
      spacing: grid.spacing,
      resolutionClamped: grid.clamped,
      usedFallbackRadius: field.usedFallbackRadius,
    };
    const voidPhase = grid.periodic && this.job.solvent.phase === "void";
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
    const { resolution, sigma, cutoff } = this.job.gaussian;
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
      this.report = {
        ...EMPTY_REPORT,
        shape: shapeOf(grid),
        spacing: grid.spacing,
        resolutionClamped: grid.clamped,
      };
      const isovalue = this.job.gaussian.isovalue ?? autoIsovalue(values.data);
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
