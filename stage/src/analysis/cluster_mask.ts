/**
 * Named cluster mask columns + COM / Rg from mask (no re-clustering).
 *
 * Pipeline contract: each {@link ClusterModifier} writes `cluster_{slot}`
 * (e.g. `cluster_1`). Downstream COM / Rg pick a column explicitly or auto.
 */

import type { Box, Frame } from "@molcrafts/molvis-core/molrs";
import { micDisplacements } from "../coords/mic";
import { viewAtomCoords } from "../io/atom_coords";

/** Column name prefix: `cluster_1`, `cluster_2`, … */
export const CLUSTER_COLUMN_PREFIX = "cluster_";

/** @deprecated Prefer {@link clusterColumnName}; kept for one-release read compat. */
export const CLUSTER_MASK_COLUMN = "cluster_mask";

const CLUSTER_SLOT_RE = /^cluster_(\d+)$/;

export function clusterColumnName(slot: number): string {
  const s = Math.max(1, Math.floor(slot));
  return `${CLUSTER_COLUMN_PREFIX}${s}`;
}

export function parseClusterSlot(column: string): number | null {
  const m = CLUSTER_SLOT_RE.exec(column);
  if (!m) return null;
  return Number.parseInt(m[1], 10);
}

/** True for `cluster_1`… and legacy `cluster_mask`. */
export function isClusterMaskColumn(name: string): boolean {
  return name === CLUSTER_MASK_COLUMN || CLUSTER_SLOT_RE.test(name);
}

/**
 * List cluster mask columns on the atoms block, sorted by slot ascending.
 * Legacy `cluster_mask` is appended last if present.
 */
export function listClusterColumns(frame: Frame): string[] {
  if (!frame.has("atoms")) return [];
  const atoms = frame.get("atoms");
  const numbered: { slot: number; name: string }[] = [];
  let legacy = false;
  for (const key of atoms.keys()) {
    const slot = parseClusterSlot(key);
    if (slot !== null && atoms.has(key)) {
      numbered.push({ slot, name: key });
    } else if (key === CLUSTER_MASK_COLUMN && atoms.has(key)) {
      legacy = true;
    }
  }
  numbered.sort((a, b) => a.slot - b.slot);
  const names = numbered.map((e) => e.name);
  if (legacy) names.push(CLUSTER_MASK_COLUMN);
  return names;
}

/**
 * Resolve which mask column to use.
 * @param preferred Explicit column; if missing on frame, falls through to auto.
 * @returns column name or null
 */
export function resolveClusterColumn(
  frame: Frame,
  preferred?: string | null,
): string | null {
  if (!frame.has("atoms")) return null;
  const atoms = frame.get("atoms");
  if (preferred) {
    if (atoms.has(preferred)) return preferred;
  }
  const cols = listClusterColumns(frame);
  return cols.length > 0 ? cols[cols.length - 1] : null;
}

export interface ClusterMaskPropertiesParams {
  /** Per-particle masses, overriding the mass column or default unit weights. */
  masses?: Float64Array | null;
  /** When true (default), try to read atoms.`mass` if present. */
  useMassColumn?: boolean;
}

export interface ClusterMaskPropertiesResult {
  /** Contiguous cluster ids present in the mask (sorted ascending). */
  clusterIds: Int32Array;
  /** COM per cluster, flat [x0,y0,z0, …]. Length = 3 * numClusters. */
  centersOfMass: Float64Array;
  /** Total mass per cluster, falling back to the atom count for nonpositive totals. */
  clusterMasses: Float64Array;
  /** Radius of gyration per cluster. */
  radiiOfGyration: Float64Array;
  numClusters: number;
  /** Column that was read. */
  column: string;
}

/**
 * Read a cluster mask column from atoms.
 * @param column Preferred name; omit / null → auto via {@link resolveClusterColumn}.
 */
export function readClusterMask(
  frame: Frame,
  column?: string | null,
): { mask: Int32Array; column: string } | null {
  if (!frame.has("atoms")) return null;
  const atoms = frame.get("atoms");
  const n = atoms.nRows;
  if (n < 1) return null;
  const col = resolveClusterColumn(frame, column);
  if (!col) return null;
  if (!atoms.has(col)) return null;
  const mask = atoms.view(col) as Int32Array;
  if (!mask || mask.length < n) return null;
  return {
    mask: mask.length === n ? mask : mask.subarray(0, n),
    column: col,
  };
}

function resolveMasses(
  frame: Frame,
  n: number,
  params: ClusterMaskPropertiesParams,
): Float64Array | null {
  if (params.masses && params.masses.length >= n) {
    return params.masses.length === n
      ? params.masses
      : params.masses.subarray(0, n);
  }
  if (params.useMassColumn !== false) {
    const atoms = frame.has("atoms") ? frame.get("atoms") : undefined;
    if (atoms?.has("mass")) {
      const mass = atoms.view("mass") as Float64Array;
      if (mass && mass.length >= n) {
        return mass.length === n ? mass : mass.subarray(0, n);
      }
    }
  }
  return null;
}

/**
 * Group atom indices by non-negative cluster id.
 * Returns sorted cluster ids and parallel index lists.
 */
export function groupByClusterMask(mask: Int32Array): {
  clusterIds: number[];
  groups: number[][];
} {
  const map = new Map<number, number[]>();
  for (let i = 0; i < mask.length; i++) {
    const c = mask[i];
    if (c < 0) continue;
    let g = map.get(c);
    if (!g) {
      g = [];
      map.set(c, g);
    }
    g.push(i);
  }
  const clusterIds = [...map.keys()].sort((a, b) => a - b);
  const groups = clusterIds.map((id) => map.get(id) ?? []);
  return { clusterIds, groups };
}

/** Unwrap the packed, cluster-ordered coordinates in place. */
function unwrapClusters(
  box: Box,
  groups: number[][],
  x: Float64Array,
  y: Float64Array,
  z: Float64Array,
): void {
  const n = x.length;
  const rx = new Float64Array(n);
  const ry = new Float64Array(n);
  const rz = new Float64Array(n);
  let start = 0;
  for (const group of groups) {
    const end = start + group.length;
    rx.fill(x[start], start, end);
    ry.fill(y[start], start, end);
    rz.fill(z[start], start, end);
    start = end;
  }
  const { dx, dy, dz } = micDisplacements(box, rx, ry, rz, x, y, z, n);
  for (let i = 0; i < n; i++) {
    x[i] = rx[i] + dx[i];
    y[i] = ry[i] + dy[i];
    z[i] = rz[i] + dz[i];
  }
}

/**
 * Compute COM and Rg for each cluster from a per-atom mask.
 * Positions are unwrapped relative to the first atom in each cluster (MIC).
 * Clusters with zero total mass use their geometric center.
 */
export function computeClusterMaskProperties(
  frame: Frame,
  mask: Int32Array,
  params: ClusterMaskPropertiesParams = {},
  column = "",
): ClusterMaskPropertiesResult | null {
  if (!frame.has("atoms")) return null;
  const atoms = frame.get("atoms");
  const n = atoms.nRows;
  if (mask.length < n) return null;

  const { clusterIds, groups } = groupByClusterMask(
    mask.length === n ? mask : mask.subarray(0, n),
  );
  const numClusters = clusterIds.length;
  const centersOfMass = new Float64Array(numClusters * 3);
  const clusterMasses = new Float64Array(numClusters);
  const radiiOfGyration = new Float64Array(numClusters);

  // Pack only assigned atoms, in cluster order. WASM allocations in delta
  // can detach the frame's coordinate and mass views.
  const coords = viewAtomCoords(atoms);
  if (!coords) return null;
  const masses = resolveMasses(frame, n, params);
  const count = groups.reduce((sum, group) => sum + group.length, 0);
  const ux = new Float64Array(count);
  const uy = new Float64Array(count);
  const uz = new Float64Array(count);
  const weights = new Float64Array(count);
  let row = 0;
  for (const group of groups) {
    for (const i of group) {
      ux[row] = coords.x[i];
      uy[row] = coords.y[i];
      uz[row] = coords.z[i];
      weights[row] = masses ? masses[i] : 1;
      row++;
    }
  }

  const box = count ? frame.box : undefined;
  if (box) {
    try {
      unwrapClusters(box, groups, ux, uy, uz);
    } finally {
      box.free();
    }
  }

  let start = 0;
  for (let ci = 0; ci < numClusters; ci++) {
    const end = start + groups[ci].length;
    let mSum = 0;
    let cx = 0;
    let cy = 0;
    let cz = 0;

    for (let i = start; i < end; i++) {
      const m = weights[i];
      mSum += m;
      cx += m * ux[i];
      cy += m * uy[i];
      cz += m * uz[i];
    }

    // Only the center falls back to equal weights. Keep the original
    // weights for Rg and the existing atom-count fallback for mass.
    if (mSum === 0) {
      cx = 0;
      cy = 0;
      cz = 0;
      for (let i = start; i < end; i++) {
        cx += ux[i];
        cy += uy[i];
        cz += uz[i];
      }
    }
    if (mSum <= 0) mSum = groups[ci].length;
    cx /= mSum;
    cy /= mSum;
    cz /= mSum;

    centersOfMass[ci * 3] = cx;
    centersOfMass[ci * 3 + 1] = cy;
    centersOfMass[ci * 3 + 2] = cz;
    clusterMasses[ci] = mSum;

    let rg2 = 0;
    for (let i = start; i < end; i++) {
      const m = weights[i];
      const dx = ux[i] - cx;
      const dy = uy[i] - cy;
      const dz = uz[i] - cz;
      rg2 += m * (dx * dx + dy * dy + dz * dz);
    }
    radiiOfGyration[ci] = Math.sqrt(rg2 / mSum);
    start = end;
  }

  return {
    clusterIds: Int32Array.from(clusterIds),
    centersOfMass,
    clusterMasses,
    radiiOfGyration,
    numClusters,
    column,
  };
}

/**
 * Build a chart-friendly summary from a mask (sizes histogram source).
 */
export function summarizeClusterMask(mask: Int32Array): {
  clusterIdx: Int32Array;
  clusterSizes: Uint32Array;
  numClusters: number;
} {
  const { clusterIds, groups } = groupByClusterMask(mask);
  const numClusters = clusterIds.length;
  const remap = new Map(clusterIds.map((id, i) => [id, i]));
  const clusterIdx = new Int32Array(mask.length);
  for (let i = 0; i < mask.length; i++) {
    const c = mask[i];
    clusterIdx[i] = c < 0 ? -1 : (remap.get(c) ?? -1);
  }
  const clusterSizes = new Uint32Array(numClusters);
  for (let i = 0; i < numClusters; i++) {
    clusterSizes[i] = groups[i].length;
  }
  return { clusterIdx, clusterSizes, numClusters };
}
