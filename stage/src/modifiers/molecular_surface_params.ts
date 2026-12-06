/**
 * The parameters of {@link ./MolecularSurfaceModifier Molecular surface}:
 * its algorithms, each algorithm's own parameter record, their defaults, and
 * the declared schema that checks a saved project or an RPC patch against
 * them.
 */

import type { ModifierSchema } from "../pipeline/param_schema";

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

/**
 * One record per algorithm, kept whole when the algorithm switches. A
 * Gaussian `cutoff` or `isovalue` of `null` is automatic: molrs picks the
 * cutoff, and the isovalue is a tenth of the peak.
 */
export const MOLECULAR_SURFACE_SCHEMA: ModifierSchema = {
  params: {
    algorithm: {
      kind: "enum",
      label: "Algorithm",
      description:
        "vdw, sas, ses: solvent family; gaussian: density isosurface; hull: convex envelope; alpha: alpha shape",
      options: SURFACE_ALGORITHMS,
      default: "ses",
    },
    solvent: {
      kind: "record",
      label: "Solvent surface",
      description: "Parameters of the vdw, sas and ses algorithms",
      fields: {
        resolution: {
          kind: "number",
          label: "Resolution",
          description: "Voxel spacing",
          default: DEFAULT_SOLVENT_PARAMS.resolution,
          min: 0,
          minExclusive: true,
          unit: "Å",
        },
        probeRadius: {
          kind: "number",
          label: "Probe radius",
          description: "Solvent probe radius; 1.4 is water",
          default: DEFAULT_SOLVENT_PARAMS.probeRadius,
          min: 0,
          unit: "Å",
        },
        radiusScale: {
          kind: "number",
          label: "Radius scale",
          description: "Multiplier on tabulated van der Waals radii",
          default: DEFAULT_SOLVENT_PARAMS.radiusScale,
          min: 0,
          minExclusive: true,
        },
        radiusSet: {
          kind: "enum",
          label: "Radii",
          description: "Radius table: Spacefill's (tkatchenko) or bondi",
          options: RADIUS_SETS,
          default: DEFAULT_SOLVENT_PARAMS.radiusSet,
        },
        domain: {
          kind: "enum",
          label: "Domain",
          description:
            "atoms: closed around the atoms; cell: periodic through the cell faces",
          options: SURFACE_DOMAINS,
          default: DEFAULT_SOLVENT_PARAMS.domain,
        },
        caps: {
          kind: "boolean",
          label: "Caps",
          description: "Close a cell surface where the faces cut it",
          default: DEFAULT_SOLVENT_PARAMS.caps,
        },
        phase: {
          kind: "enum",
          label: "Phase",
          description: "Mesh the material or the probe-occupiable void",
          options: SURFACE_PHASES,
          default: DEFAULT_SOLVENT_PARAMS.phase,
        },
        colorBy: {
          kind: "enum",
          label: "Color by",
          description: "Paint a void uniformly or by whether a pore spans",
          options: SURFACE_COLORINGS,
          default: DEFAULT_SOLVENT_PARAMS.colorBy,
        },
      },
    },
    gaussian: {
      kind: "record",
      label: "Gaussian density",
      description: "Parameters of the gaussian algorithm",
      fields: {
        resolution: {
          kind: "number",
          label: "Resolution",
          description: "Voxel spacing",
          default: DEFAULT_GAUSSIAN_PARAMS.resolution,
          min: 0,
          minExclusive: true,
          unit: "Å",
        },
        sigma: {
          kind: "number",
          label: "Sigma",
          description: "Gaussian kernel width",
          default: DEFAULT_GAUSSIAN_PARAMS.sigma,
          min: 0,
          minExclusive: true,
          unit: "Å",
        },
        cutoff: {
          kind: "number",
          label: "Cutoff",
          description: "Kernel truncation radius; null lets molrs choose",
          default: null,
          nullable: true,
          min: 0,
          minExclusive: true,
          unit: "Å",
        },
        isovalue: {
          kind: "number",
          label: "Isovalue",
          description: "Level set to mesh; null picks a tenth of the peak",
          default: null,
          nullable: true,
          min: 0,
          minExclusive: true,
        },
      },
    },
    alpha: {
      kind: "record",
      label: "Alpha shape",
      description: "Parameters of the alpha algorithm",
      fields: {
        probeRadius: {
          kind: "number",
          label: "Probe radius",
          description: "Tetrahedra smaller than this sphere are solid",
          default: DEFAULT_ALPHA_PARAMS.probeRadius,
          min: 0,
          minExclusive: true,
          unit: "Å",
        },
        smoothing: {
          kind: "number",
          label: "Smoothing",
          description: "Smoothing passes; 0 leaves raw facets",
          default: DEFAULT_ALPHA_PARAMS.smoothing,
          min: 0,
          integer: true,
        },
      },
    },
  },
  io: {
    reads: ["atoms.x", "atoms.y", "atoms.z", "atoms.element"],
    writes: [],
    produces: ["surface"],
  },
};
