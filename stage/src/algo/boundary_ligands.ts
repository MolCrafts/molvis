/**
 * VESTA boundary mode 2 — "Search additional atoms if A1 is included in the
 * boundary" (manual §8.1.2), the default for "Search A2 bonded to A1".
 *
 * A Boundary cluster holds only the atoms inside the drawing boundary, so a
 * cation near a cell face would lose the ligands across it and its
 * coordination polyhedron would be cut. This adds, for every A1 atom of the
 * cluster, the periodic images of its A2 partners that lie outside it. A1
 * atoms outside the boundary are never added.
 *
 * Pure geometry over a Frame: no pipeline, no renderer.
 */

import { AtomSpecies } from "@molcrafts/molvis-core";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { viewAtomCoords } from "../io/atom_coords";
import { gatherRows } from "../system/block_rows";
import { normalizeElement } from "../system/elements";
import type { BondPairSpec } from "./bond_pairs";
import { forEachPointPair, latticeShifts } from "./periodic_images";

/**
 * Frame metadata a Boundary step writes on its cluster: the reach (Å) it
 * drew the cell's boundary with. Its presence says the atoms are the content
 * of a drawing boundary on a known lattice, not a free cluster.
 */
export const BOUNDARY_REACH_META = "boundary_reach";

/** Two positions closer than this (Å) are one atom. */
const SAME_SITE = 1e-3;

/** Whether `frame` is a Boundary cluster (see {@link BOUNDARY_REACH_META}). */
export function isBoundaryCluster(frame: Frame): boolean {
  return typeof frame.getMeta(BOUNDARY_REACH_META) === "number";
}

/**
 * `frame` (a Boundary cluster on its lattice) with a copy of every A2
 * partner of an A1 atom that lies outside the cluster — every column of the
 * partner's row copied, moved by a lattice vector. Returns `frame` itself
 * when nothing is missing. Partners are images of the cluster's own A2 atoms
 * by one cell in each direction, which reaches every partner of a spec whose
 * `max` is shorter than the cell.
 */
export function withBoundaryLigands(
  frame: Frame,
  specs: readonly BondPairSpec[],
): Frame {
  const box = frame.box;
  if (!box || specs.length === 0 || !frame.has("atoms")) return frame;
  const atoms = frame.get("atoms");
  const coords = viewAtomCoords(atoms);
  const species = new AtomSpecies(atoms);
  if (!coords || !species.has()) return frame;
  const n = atoms.nRows;
  // Copied before anything allocates in WASM: growing its memory detaches
  // the views.
  const x = Float64Array.from(coords.x);
  const y = Float64Array.from(coords.y);
  const z = Float64Array.from(coords.z);
  const elements = species.symbols().map(normalizeElement);
  const shifts = latticeShifts(box);
  const cutoff = Math.max(...specs.map((s) => s.max));
  const centres = new Set(specs.map((s) => s.a1));
  const partners = new Set(specs.map((s) => s.a2));

  // The cluster's A1 atoms, then the images of its A2 atoms by one cell
  // that lie within the cutoff of them (their bounding box, padded): one
  // cell-list search instead of every A1 × A2 × image.
  const points: number[] = [];
  const owner: number[] = [];
  const shiftOf: number[] = [];
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let c = 0; c < n; c++) {
    if (!centres.has(elements[c])) continue;
    const p = [x[c], y[c], z[c]];
    points.push(...p);
    owner.push(c);
    shiftOf.push(-1);
    for (let d = 0; d < 3; d++) {
      lo[d] = Math.min(lo[d], p[d] - cutoff);
      hi[d] = Math.max(hi[d], p[d] + cutoff);
    }
  }
  const nCentres = owner.length;
  if (nCentres === 0) return frame;
  for (let j = 0; j < n; j++) {
    if (!partners.has(elements[j])) continue;
    shifts.forEach(([sx, sy, sz], k) => {
      const p = [x[j] + sx, y[j] + sy, z[j] + sz];
      if (p.some((v, d) => v < lo[d] || v > hi[d])) return;
      points.push(...p);
      owner.push(j);
      shiftOf.push(k);
    });
  }

  // Candidates in the order of the A1 atoms, their specs, their partners
  // and the shifts, so the rows added do not depend on the search's order.
  const found: Array<{ key: number[]; j: number; p: number[] }> = [];
  forEachPointPair(points, cutoff, (a, b, d) => {
    if (a < nCentres === b < nCentres || d < SAME_SITE) return;
    const [ci, li] = a < nCentres ? [a, b] : [b, a];
    const c = owner[ci];
    const j = owner[li];
    const spec = specs.findIndex(
      (s) =>
        s.a1 === elements[c] &&
        s.a2 === elements[j] &&
        d >= s.min &&
        d <= s.max,
    );
    if (spec < 0) return;
    const p = [points[3 * li], points[3 * li + 1], points[3 * li + 2]];
    found.push({ key: [c, spec, j, shiftOf[li]], j, p });
  });
  found.sort((u, v) => {
    for (let k = 0; k < u.key.length; k++) {
      if (u.key[k] !== v.key[k]) return u.key[k] - v.key[k];
    }
    return 0;
  });

  const sites = new SiteSet(x, y, z);
  const sources: number[] = [];
  const added: number[] = [];
  for (const { j, p } of found) {
    if (!sites.add(p[0], p[1], p[2])) continue;
    sources.push(j);
    added.push(...p);
  }
  if (sources.length === 0) return frame;
  return withRows(frame, atoms, coords.columns, sources, added);
}

/** Positions already holding an atom, hashed on a {@link SAME_SITE} grid. */
class SiteSet {
  private readonly keys = new Set<string>();

  constructor(x: Float64Array, y: Float64Array, z: Float64Array) {
    for (let i = 0; i < x.length; i++) this.add(x[i], y[i], z[i]);
  }

  /** Record a position; false when an atom is already there. */
  add(x: number, y: number, z: number): boolean {
    const cell = [x, y, z].map((v) => Math.round(v / SAME_SITE));
    // A site within SAME_SITE may round into a neighbouring grid cell.
    for (const dx of [-1, 0, 1]) {
      for (const dy of [-1, 0, 1]) {
        for (const dz of [-1, 0, 1]) {
          const key = `${cell[0] + dx},${cell[1] + dy},${cell[2] + dz}`;
          if (this.keys.has(key)) return false;
        }
      }
    }
    this.keys.add(cell.join(","));
    return true;
  }
}

/** `frame` with the atoms block extended by copies of `sources` at `xyz`. */
function withRows(
  frame: Frame,
  atoms: Block,
  columns: { x: string; y: string; z: string },
  sources: readonly number[],
  xyz: readonly number[],
): Frame {
  const n = atoms.nRows;
  const rows = [...Array.from({ length: n }, (_, i) => i), ...sources];
  const block = new Block();
  gatherRows(atoms, block, rows);
  for (const [d, name] of [columns.x, columns.y, columns.z].entries()) {
    const values = Float64Array.from(atoms.view(name) as Float64Array);
    const column = new Float64Array(rows.length);
    column.set(values);
    for (let k = 0; k < sources.length; k++) column[n + k] = xyz[3 * k + d];
    block.set(name, column);
  }

  const result = new Frame();
  result.set("atoms", block);
  for (const name of frame.keys()) {
    if (name !== "atoms") result.set(name, frame.get(name));
  }
  for (const key of frame.metaKeys()) {
    const value = frame.getMeta(key);
    if (value !== undefined) result.setMeta(key, value);
  }
  const box = frame.box;
  if (box) result.box = box;
  return result;
}
