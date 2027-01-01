import { toRowIndex } from "@molcrafts/molvis-core";
import {
  Cluster,
  type Frame,
  type ClusterResult as WasmClusterResult,
} from "@molcrafts/molvis-core/molrs";
import { SpatialNeighborQuery } from "../algo/neighbor_list";
import { SelectionMask } from "../pipeline/types";
import { buildAtomSubFrame } from "./frame_subset";
import { estimateRMax } from "./utils";

export type ConnectivityMode = "cutoff" | "bonds";

export interface ClusterParams {
  /** Connectivity: "cutoff" (distance) or "bonds" (topology subgraphs). Default "cutoff". */
  mode?: ConnectivityMode;
  /** Neighbor cutoff (cutoff mode only). Auto if omitted. */
  rMax?: number;
  /**
   * Minimum particles for a valid cluster (cutoff mode). Default 1 — a lone
   * atom is a cluster. Ignored in bonds mode (always 1).
   */
  minClusterSize?: number;
  /** Only these rows can connect or join clusters. An empty list assigns -1 to every row. */
  selectedIndices?: number[];
  /**
   * Sort cluster IDs by descending size. Default **false** (stable discovery
   * order). Table UIs sort by column header instead.
   */
  sortBySize?: boolean;
}

export interface ClusterResult {
  /** Per-atom cluster ID. -1 = not selected / filtered. */
  clusterIdx: Int32Array;
  /** Size of each cluster (length = numClusters). */
  clusterSizes: Uint32Array;
  numClusters: number;
  nParticles: number;
  mode: ConnectivityMode;
  rMax: number;
  minClusterSize: number;
}

/**
 * Cluster analysis on a frame.
 *
 * - **cutoff**: LinkedCell neighbor graph → BFS components (freud-style).
 * - **bonds**: molecular topology subgraphs from the bonds block (atomi/atomj);
 *   no distance parameter; selected isolates form size-1 components.
 */
export function computeClusters(
  frame: Frame,
  params: ClusterParams = {},
): ClusterResult | null {
  const atoms = frame.has("atoms") ? frame.get("atoms") : undefined;
  if (!atoms || atoms.nRows < 1) return null;

  const nParticles = atoms.nRows;
  const mode = params.mode ?? "cutoff";
  const minClusterSize =
    mode === "bonds" ? 1 : Math.max(1, params.minClusterSize ?? 1);
  const sortBySize = params.sortBySize ?? false;
  const rMax = mode === "bonds" ? 0 : (params.rMax ?? estimateRMax(frame));
  const selection = params.selectedIndices
    ? SelectionMask.fromIndices(nParticles, params.selectedIndices)
    : undefined;

  if (selection?.isEmpty()) {
    return {
      clusterIdx: new Int32Array(nParticles).fill(-1),
      clusterSizes: new Uint32Array(0),
      numClusters: 0,
      nParticles,
      mode,
      rMax,
      minClusterSize,
    };
  }

  if (mode === "bonds") {
    return computeClustersByBonds(frame, nParticles, sortBySize, selection);
  }
  return computeClustersByCutoff(
    frame,
    nParticles,
    minClusterSize,
    sortBySize,
    rMax,
    selection && !selection.isAll() ? selection.getIndices() : undefined,
  );
}

// ---------------------------------------------------------------------------
// Cutoff-distance mode (WASM LinkedCell + Cluster)
// ---------------------------------------------------------------------------

function computeClustersByCutoff(
  frame: Frame,
  nParticles: number,
  minClusterSize: number,
  sortBySize: boolean,
  rMax: number,
  rows?: number[],
): ClusterResult | null {
  if (rMax <= 0) return null;

  const subset = rows ? buildAtomSubFrame(frame, rows) : null;
  if (rows && !subset) return null;
  let query: SpatialNeighborQuery | null = null;
  let nlist: ReturnType<SpatialNeighborQuery["build"]> | null = null;
  let cluster: Cluster | null = null;
  let wasmResult: WasmClusterResult | null = null;

  try {
    query = new SpatialNeighborQuery(rMax);
    nlist = query.build(subset ?? frame);
    cluster = new Cluster(minClusterSize);
    wasmResult = cluster.compute({ pairs: nlist });
    // `cluster_idx` is -1 for atoms in a cluster below `min_cluster_size`.
    const data = wasmResult.toJSON() as {
      cluster_idx: { data: number[] };
      cluster_sizes: number[];
      n_clusters: number;
    };

    let clusterIdx: Int32Array = Int32Array.from(data.cluster_idx.data);
    let clusterSizes: Uint32Array = Uint32Array.from(data.cluster_sizes);
    let numClusters = data.n_clusters;

    if (sortBySize) {
      ({ clusterIdx, clusterSizes, numClusters } = sortClusters(
        clusterIdx,
        clusterSizes,
        numClusters,
      ));
    }

    if (rows) {
      const fullIdx = new Int32Array(nParticles).fill(-1);
      for (let i = 0; i < rows.length; i++) fullIdx[rows[i]] = clusterIdx[i];
      clusterIdx = fullIdx;
    }

    return {
      clusterIdx,
      clusterSizes,
      numClusters,
      nParticles,
      mode: "cutoff",
      rMax,
      minClusterSize,
    };
  } finally {
    wasmResult?.free();
    cluster?.free();
    nlist?.free();
    query?.free();
    subset?.free();
  }
}

// ---------------------------------------------------------------------------
// Bond topology: connected components on the molecular graph (no params)
// ---------------------------------------------------------------------------

/**
 * Union–find on atomi/atomj edges between selected atoms. Isolates
 * form size-1 clusters. No min-size filter and no distance cutoff.
 */
function computeClustersByBonds(
  frame: Frame,
  nParticles: number,
  sortBySize: boolean,
  selection?: SelectionMask,
): ClusterResult {
  const parent = new Int32Array(nParticles);
  for (let i = 0; i < nParticles; i++) parent[i] = i;

  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let c = x;
    while (parent[c] !== c) {
      const p = parent[c];
      parent[c] = r;
      c = p;
    }
    return r;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const bonds = frame.has("bonds") ? frame.get("bonds") : undefined;
  if (bonds && bonds.nRows > 0) {
    const atomi = bonds.has("atomi")
      ? (bonds.view("atomi") as BigUint64Array)
      : null;
    const atomj = bonds.has("atomj")
      ? (bonds.view("atomj") as BigUint64Array)
      : null;
    if (atomi && atomj) {
      const nb = Math.min(atomi.length, atomj.length, bonds.nRows);
      for (let b = 0; b < nb; b++) {
        const i = toRowIndex(atomi[b]);
        const j = toRowIndex(atomj[b]);
        if (selection && (!selection.isSelected(i) || !selection.isSelected(j)))
          continue;
        if (i < nParticles && j < nParticles) unite(i, j);
      }
    }
  }

  // Contiguous IDs in first-seen order (root appearance order).
  const rootToId = new Map<number, number>();
  const sizes: number[] = [];
  const clusterIdx = new Int32Array(nParticles).fill(-1);

  for (let i = 0; i < nParticles; i++) {
    if (selection && !selection.isSelected(i)) continue;
    const root = find(i);
    let id = rootToId.get(root);
    if (id === undefined) {
      id = sizes.length;
      rootToId.set(root, id);
      sizes.push(0);
    }
    clusterIdx[i] = id;
    sizes[id]++;
  }

  const clusterSizes = new Uint32Array(sizes);
  const numClusters = sizes.length;

  if (sortBySize && numClusters > 1) {
    return {
      ...sortClusters(clusterIdx, clusterSizes, numClusters),
      nParticles,
      mode: "bonds" as const,
      rMax: 0,
      minClusterSize: 1,
    };
  }

  return {
    clusterIdx,
    clusterSizes,
    numClusters,
    nParticles,
    mode: "bonds",
    rMax: 0,
    minClusterSize: 1,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sortClusters(
  clusterIdx: Int32Array,
  clusterSizes: Uint32Array,
  numClusters: number,
): { clusterIdx: Int32Array; clusterSizes: Uint32Array; numClusters: number } {
  const order = Array.from({ length: numClusters }, (_, i) => i);
  order.sort((a, b) => clusterSizes[b] - clusterSizes[a]);

  const remap = new Int32Array(numClusters);
  for (let newId = 0; newId < numClusters; newId++) {
    remap[order[newId]] = newId;
  }

  const newIdx = new Int32Array(clusterIdx.length);
  for (let i = 0; i < clusterIdx.length; i++) {
    newIdx[i] = clusterIdx[i] >= 0 ? remap[clusterIdx[i]] : -1;
  }

  const newSizes = new Uint32Array(numClusters);
  for (let newId = 0; newId < numClusters; newId++) {
    newSizes[newId] = clusterSizes[order[newId]];
  }

  return { clusterIdx: newIdx, clusterSizes: newSizes, numClusters };
}
