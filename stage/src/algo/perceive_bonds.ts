import { AtomSpecies, toDomainUint } from "@molcrafts/molvis-core";
import { Block, type Box, Frame } from "@molcrafts/molvis-core/molrs";
import { viewAtomCoords } from "../io/atom_coords";
import { shouldDrawBox } from "../io/box_presence";
import { normalizeElement, PeriodicTable } from "../system/elements";
import {
  isExactOrigin,
  shouldSkipOriginSentinelsForFrame,
} from "../system/occupancy";
import { type BondPairSpec, BondPairTable } from "./bond_pairs";
import { SpatialNeighborQuery } from "./neighbor_list";
import {
  BOND_IMAGE_COLUMNS,
  needsExplicitImages,
  periodicImagePairs,
} from "./periodic_images";

/**
 * How a pair of atoms is judged to be bonded: a fixed `distance`, summed
 * `covalent` radii, or per-element-pair windows (`pairs`, VESTA style).
 */
export type BondCriterion = "distance" | "covalent" | "pairs";

/** Fallback covalent radius (carbon, Å) when an element is unknown. */
const FALLBACK_RADIUS = 0.77;

/**
 * Geometry → bond topology. No pipeline, no modifier, no DOM.
 *
 * Construct → set criterion / cutoffs → {@link PerceiveBonds.apply}.
 * The compute worker uses {@link PerceiveBonds.forForceField}; the pipeline
 * modifier is a thin wrapper around the same object.
 */
export class PerceiveBonds {
  criterion: BondCriterion = "covalent";
  /** Fixed distance cutoff in Å (`distance` criterion). */
  cutoff = 1.8;
  /** Scale on summed covalent radii (`covalent` criterion). */
  tolerance = 1.2;
  /**
   * Lower distance bound in Å; pairs closer than this are rejected
   * (`distance` / `covalent` — a pair spec carries its own `min`).
   */
  minDistance = 0.4;
  /** Element-pair windows (`pairs` criterion). */
  pairs: readonly BondPairSpec[] = [];

  /** True when `frame` has the string `element` column covalent mode needs. */
  static hasElementData(frame: Frame): boolean {
    if (!frame.has("atoms")) return false;
    const atoms = frame.get("atoms");
    return new AtomSpecies(atoms).has();
  }

  /**
   * Force-field preflight: covalent when `element` exists, else fixed
   * distance. Returns a new frame (caller owns it).
   */
  static forForceField(input: Frame): Frame {
    const job = new PerceiveBonds();
    job.criterion = PerceiveBonds.hasElementData(input)
      ? "covalent"
      : "distance";
    return job.apply(input);
  }

  /**
   * Rebuild `bonds` from geometry. Returns `input` unchanged when there
   * is nothing to perceive; otherwise a new frame with atoms + bonds.
   */
  apply(input: Frame): Frame {
    const atoms = input.has("atoms") ? input.get("atoms") : undefined;
    if (!atoms || atoms.nRows < 2) return input;

    const coords = viewAtomCoords(atoms);
    if (!coords) return input;

    const elements = new AtomSpecies(atoms).has()
      ? new AtomSpecies(atoms).symbols().map(normalizeElement)
      : undefined;
    if (this.criterion !== "distance" && !elements) return input;

    const radii = elements
      ? elements.map((el) => PeriodicTable[el]?.radius ?? FALLBACK_RADIUS)
      : undefined;
    const pairTable =
      this.criterion === "pairs" ? new BondPairTable(this.pairs) : undefined;

    const searchCutoff = pairTable
      ? pairTable.maxLength
      : this.searchCutoff(radii);
    if (searchCutoff <= 0) return input;

    const minSq = pairTable ? 0 : this.minDistance * this.minDistance;
    const tol = this.tolerance;
    const fixedSq = this.cutoff * this.cutoff;
    const covalent = this.criterion === "covalent";

    const bondI: number[] = [];
    const bondJ: number[] = [];

    const n = atoms.nRows;
    const dropSentinels = shouldSkipOriginSentinelsForFrame(
      input,
      coords.x,
      coords.y,
      coords.z,
      n,
    );
    // LinkedCell reads literal x/y/z. Only wrapped `x` frames carry the box
    // into the search; unwrapped xu/yu/zu use free boundaries (wrapping
    // invents bonds). When origin sentinels must be dropped, filter them out
    // *before* the search: molpack parks every unplaced atom at exact (0,0,0),
    // so k coincident sentinels land in one cell and generate O(k²) pairs
    // before a per-pair check could discard them.
    const literalXyz = coords.columns.x === "x";
    // A cell too thin for the minimum image: an A1–A2 pair can bond through
    // two images (cubic SrTiO3, Ti–O), so list each image as its own bond.
    const cell = literalXyz && pairTable && elements ? input.box : undefined;
    if (
      cell &&
      pairTable &&
      elements &&
      shouldDrawBox(cell) &&
      needsExplicitImages(cell, searchCutoff)
    ) {
      return PerceiveBonds.pairsThroughImages(
        input,
        atoms,
        cell,
        pairTable,
        elements,
        dropSentinels,
        searchCutoff,
      );
    }
    let searchFrame: Frame;
    let tempFrame: Frame | undefined;
    // Maps a search-frame row back to its original atom index; undefined when
    // the search runs over `input` unfiltered (identity mapping).
    let indexMap: Int32Array | undefined;

    if (!dropSentinels && literalXyz) {
      searchFrame = input;
    } else {
      const included: number[] = [];
      for (let i = 0; i < n; i++) {
        if (
          dropSentinels &&
          isExactOrigin(coords.x[i], coords.y[i], coords.z[i])
        ) {
          continue;
        }
        included.push(i);
      }
      indexMap = Int32Array.from(included);
      const m = included.length;
      const sx = new Float64Array(m);
      const sy = new Float64Array(m);
      const sz = new Float64Array(m);
      for (let k = 0; k < m; k++) {
        const i = included[k];
        sx[k] = coords.x[i];
        sy[k] = coords.y[i];
        sz[k] = coords.z[i];
      }
      tempFrame = new Frame();
      const tempAtoms = new Block();
      tempAtoms.set("x", sx);
      tempAtoms.set("y", sy);
      tempAtoms.set("z", sz);
      tempFrame.set("atoms", tempAtoms);
      // Wrapped coords keep PBC; unwrapped stay free-boundary.
      if (literalXyz) {
        const box = input.box;
        if (box) tempFrame.box = box;
      }
      searchFrame = tempFrame;
    }

    const query = new SpatialNeighborQuery(searchCutoff, {
      distSq: true,
      disp: false,
    });
    let neighbors: ReturnType<SpatialNeighborQuery["build"]> | undefined;
    try {
      neighbors = query.build(searchFrame);
      const iIdx = neighbors.queryPointIndices();
      const jIdx = neighbors.pointIndices();
      const dSq = neighbors.distSq();
      if (!dSq) {
        throw new Error(
          "neighbor table is missing the requested distSq column",
        );
      }
      const pairs = neighbors.nPairs;

      for (let p = 0; p < pairs; p++) {
        const d2 = dSq[p];
        if (d2 < minSq) continue;
        const oi = indexMap ? indexMap[iIdx[p]] : iIdx[p];
        const oj = indexMap ? indexMap[jIdx[p]] : jIdx[p];

        if (pairTable && elements) {
          if (pairTable.match(elements[oi], elements[oj], Math.sqrt(d2))) {
            bondI.push(oi);
            bondJ.push(oj);
          }
          continue;
        }

        let thresholdSq: number;
        if (covalent && radii) {
          const sum = (radii[oi] + radii[oj]) * tol;
          thresholdSq = sum * sum;
        } else {
          thresholdSq = fixedSq;
        }

        if (d2 <= thresholdSq) {
          bondI.push(oi);
          bondJ.push(oj);
        }
      }
    } finally {
      neighbors?.free();
      query.free();
      tempFrame?.free();
    }

    return PerceiveBonds.withBonds(input, atoms, bondI, bondJ);
  }

  /**
   * Cell-list search radius. Distance uses the fixed cutoff; covalent
   * uses `2 * max(radius) * tolerance`.
   */
  private searchCutoff(radii: number[] | undefined): number {
    if (this.criterion === "distance") return this.cutoff;
    let maxRadius = 0;
    if (radii) {
      for (const r of radii) if (r > maxRadius) maxRadius = r;
    }
    return 2 * maxRadius * this.tolerance;
  }

  /**
   * `pairs` bonds in a cell too thin for the minimum image: one bond row per
   * lattice image a pair bonds through, with its image columns. Origin
   * sentinels are left out of the search when `dropSentinels`.
   */
  private static pairsThroughImages(
    input: Frame,
    atoms: Block,
    box: Box,
    pairTable: BondPairTable,
    elements: readonly string[],
    dropSentinels: boolean,
    cutoff: number,
  ): Frame {
    const coords = viewAtomCoords(atoms);
    if (!coords) return input;
    const bondI: number[] = [];
    const bondJ: number[] = [];
    const kept: number[] = [];
    for (let i = 0; i < atoms.nRows; i++) {
      const sentinel =
        dropSentinels && isExactOrigin(coords.x[i], coords.y[i], coords.z[i]);
      if (!sentinel) kept.push(i);
    }
    const pairs = periodicImagePairs(
      kept.map((i) => coords.x[i]),
      kept.map((i) => coords.y[i]),
      kept.map((i) => coords.z[i]),
      box,
      cutoff,
    );
    const images: number[] = [];
    for (let p = 0; p < pairs.count; p++) {
      const oi = kept[pairs.i[p]];
      const oj = kept[pairs.j[p]];
      if (!pairTable.match(elements[oi], elements[oj], pairs.distance[p])) {
        continue;
      }
      bondI.push(oi);
      bondJ.push(oj);
      images.push(...pairs.image.subarray(3 * p, 3 * p + 3));
    }
    return PerceiveBonds.withBonds(input, atoms, bondI, bondJ, images);
  }

  /**
   * `input` with its `bonds` block replaced by the perceived pairs, with
   * {@link BOND_IMAGE_COLUMNS} when `images` (xyz triples) are given. Every
   * other block, the metadata and the box carry over unchanged.
   */
  private static withBonds(
    input: Frame,
    atoms: Block,
    bondI: number[],
    bondJ: number[],
    images?: readonly number[],
  ): Frame {
    const result = new Frame();
    result.set("atoms", atoms);
    for (const name of input.keys()) {
      if (name === "atoms" || name === "bonds") continue;
      result.set(name, input.get(name));
    }
    for (const key of input.metaKeys()) {
      const value = input.getMeta(key);
      if (value !== undefined) result.setMeta(key, value);
    }

    if (bondI.length > 0) {
      const bonds = new Block();
      bonds.set("atomi", toDomainUint(bondI));
      bonds.set("atomj", toDomainUint(bondJ));
      if (images) {
        BOND_IMAGE_COLUMNS.forEach((name, d) => {
          bonds.set(
            name,
            Int32Array.from(bondI, (_, b) => images[3 * b + d]),
          );
        });
      }
      result.set("bonds", bonds);
    }

    const box = input.box;
    if (box) result.box = box;
    return result;
  }
}
