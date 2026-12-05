/**
 * Coordination polyhedra, VESTA style (manual §12.1.4).
 *
 * The centres are the A1 atoms of every pair spec with `polyhedra` set, the
 * vertices their A2 partners within the spec's window. Partners are taken by
 * minimum image *around the centre* (VESTA boundary mode 2) — or through
 * every lattice image in a cell too thin for one — so a polyhedron
 * whose centre sits on a cell face or corner stays whole instead of being cut
 * or stretched across the cell. The faces are the convex hull of the
 * vertices; the edges are the hull edges between faces that are not
 * coplanar, so a square face is outlined, not split along its diagonal.
 *
 * Pure geometry over a Frame: no pipeline, no renderer.
 */

import { AtomSpecies } from "@molcrafts/molvis-core";
import {
  Block,
  Frame,
  imagePairs,
  needsImages,
} from "@molcrafts/molvis-core/molrs";
import { viewAtomCoords } from "../io/atom_coords";
import { shouldDrawBox } from "../io/box_presence";
import { normalizeElement } from "../system/elements";
import type { BondPairSpec } from "./bond_pairs";
import { SpatialNeighborQuery } from "./neighbor_list";
import { ConvexHull } from "./surface/convex_hull";
import type { SurfaceMesh } from "./surface_mesh";

export interface CoordinationPolyhedron {
  /** Atom row of the centre. */
  center: number;
  /** Element symbol of the centre. */
  element: string;
  /** Vertex (ligand) positions in Å, xyz triples, unwrapped around the centre. */
  vertices: Float64Array;
  /** Faces: index triples into {@link vertices}, wound outward. */
  triangles: Uint32Array;
  /** Edges: index pairs into {@link vertices}. */
  edges: Uint32Array;
}

/** Fewest ligands that span a face. */
const MIN_LIGANDS = 3;
/** Faces whose unit normals agree this closely are one planar face. */
const COPLANAR_DOT = 1 - 1e-6;

/**
 * Every coordination polyhedron the `polyhedra` specs describe in `frame`.
 * A centre with fewer than three ligands has none. Returns `[]` when no spec
 * asks for polyhedra or the frame has no element symbols.
 *
 * Only rows below `centreRows` (default: every row) may be centres: rows
 * past it are ligand copies added outside a drawing boundary, which serve
 * as vertices but would draw cut polyhedra if they were centres.
 *
 * In a periodic cell with a height at most twice the longest window, a
 * ligand can sit within it through two lattice images (cubic SrTiO3: each
 * O is 1.95 Å from the Ti on both sides); every image is then a vertex.
 */
export function findCoordinationPolyhedra(
  frame: Frame,
  specs: readonly BondPairSpec[],
  centreRows?: number,
): CoordinationPolyhedron[] {
  const centreSpecs = specs.filter((s) => s.polyhedra);
  if (centreSpecs.length === 0 || !frame.has("atoms")) return [];
  const atoms = frame.get("atoms");
  const n = atoms.nRows;
  const coords = viewAtomCoords(atoms);
  const species = new AtomSpecies(atoms);
  if (n < 2 || !coords || !species.has()) return [];
  // Copied before anything allocates in WASM: growing its memory detaches
  // the views.
  const x = Float64Array.from(coords.x);
  const y = Float64Array.from(coords.y);
  const z = Float64Array.from(coords.z);
  const elements = species.symbols().map(normalizeElement);
  const centres = Math.min(centreRows ?? n, n);
  const cutoff = Math.max(...centreSpecs.map((s) => s.max));

  const ligands = new Map<number, number[]>();
  const addLigand = (centre: number, lx: number, ly: number, lz: number) => {
    const list = ligands.get(centre);
    if (list) list.push(lx, ly, lz);
    else ligands.set(centre, [lx, ly, lz]);
  };
  const coordinates = (centre: number, ligand: number, d: number) =>
    centre < centres &&
    centreSpecs.some(
      (s) =>
        s.a1 === elements[centre] &&
        s.a2 === elements[ligand] &&
        d >= s.min &&
        d <= s.max,
    );
  // disp = r_j − r_i of the image the pair is read through.
  forEachPair(frame, coords.columns.x === "x", x, y, z, cutoff, (pair) => {
    const { i, j, d, dx, dy, dz } = pair;
    if (coordinates(i, j, d)) addLigand(i, x[i] + dx, y[i] + dy, z[i] + dz);
    if (coordinates(j, i, d)) addLigand(j, x[j] - dx, y[j] - dy, z[j] - dz);
  });

  const polyhedra: CoordinationPolyhedron[] = [];
  for (const [center, flat] of [...ligands].sort((a, b) => a[0] - b[0])) {
    const polyhedron = buildPolyhedron(
      center,
      elements[center],
      Float64Array.from(flat),
    );
    if (polyhedron) polyhedra.push(polyhedron);
  }
  return polyhedra;
}

/**
 * The polyhedron spanned by `vertices` (xyz triples): its convex hull, or for
 * coplanar vertices (a triangle, a square-planar site) the flat polygon.
 * `null` below three vertices or when they are collinear.
 */
export function buildPolyhedron(
  center: number,
  element: string,
  vertices: Float64Array,
): CoordinationPolyhedron | null {
  const count = vertices.length / 3;
  if (count < MIN_LIGANDS) return null;
  const points = {
    x: Array.from({ length: count }, (_, k) => vertices[3 * k]),
    y: Array.from({ length: count }, (_, k) => vertices[3 * k + 1]),
    z: Array.from({ length: count }, (_, k) => vertices[3 * k + 2]),
    count,
  };
  const hull = count >= 4 ? new ConvexHull(points) : null;
  const triangles =
    hull && !hull.degenerate ? hull.triangles : planarFan(vertices);
  if (!triangles) return null;
  return {
    center,
    element,
    vertices,
    triangles,
    edges: featureEdges(vertices, triangles),
  };
}

/**
 * Fan-triangulate coplanar points in angular order around their centroid.
 * `null` when they are collinear (no plane to order them in).
 */
function planarFan(vertices: Float64Array): Uint32Array | null {
  const count = vertices.length / 3;
  const c = [0, 0, 0];
  for (let k = 0; k < count; k++) {
    for (let a = 0; a < 3; a++) c[a] += vertices[3 * k + a] / count;
  }
  const rel = (k: number) => [
    vertices[3 * k] - c[0],
    vertices[3 * k + 1] - c[1],
    vertices[3 * k + 2] - c[2],
  ];
  // The widest cross product of offsets gives the plane normal.
  let normal: number[] | null = null;
  let best = 1e-12;
  for (let a = 0; a < count; a++) {
    for (let b = a + 1; b < count; b++) {
      const n = cross(rel(a), rel(b));
      const len = Math.hypot(n[0], n[1], n[2]);
      if (len > best) {
        best = len;
        normal = n.map((v) => v / len);
      }
    }
  }
  if (!normal) return null;
  const u = normalize(rel(0));
  const v = cross(normal, u);
  const order = Array.from({ length: count }, (_, k) => k).sort((a, b) => {
    const ra = rel(a);
    const rb = rel(b);
    return (
      Math.atan2(dot(ra, v), dot(ra, u)) - Math.atan2(dot(rb, v), dot(rb, u))
    );
  });
  const out: number[] = [];
  for (let t = 1; t + 1 < count; t++)
    out.push(order[0], order[t], order[t + 1]);
  return Uint32Array.from(out);
}

/**
 * Edges of a triangulated polyhedron that outline its faces: each edge on the
 * rim of an open surface, or between two triangles that are not coplanar.
 */
function featureEdges(
  vertices: Float64Array,
  triangles: Uint32Array,
): Uint32Array {
  const normals: number[][] = [];
  for (let t = 0; t < triangles.length; t += 3) {
    const p = (k: number) => [
      vertices[3 * k],
      vertices[3 * k + 1],
      vertices[3 * k + 2],
    ];
    const a = p(triangles[t]);
    const b = p(triangles[t + 1]);
    const c = p(triangles[t + 2]);
    normals.push(normalize(cross(sub(b, a), sub(c, a))));
  }
  const faces = new Map<string, { a: number; b: number; faces: number[] }>();
  for (let t = 0; t < triangles.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = triangles[t + e];
      const b = triangles[t + ((e + 1) % 3)];
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      const entry = faces.get(key) ?? {
        a: Math.min(a, b),
        b: Math.max(a, b),
        faces: [],
      };
      entry.faces.push(t / 3);
      faces.set(key, entry);
    }
  }
  const out: number[] = [];
  for (const { a, b, faces: adjacent } of faces.values()) {
    const crease =
      adjacent.length !== 2 ||
      dot(normals[adjacent[0]], normals[adjacent[1]]) < COPLANAR_DOT;
    if (crease) out.push(a, b);
  }
  return Uint32Array.from(out);
}

/** Flat-shaded triangles of `polyhedra`, one vertex per face corner. */
export function polyhedraFaceMesh(
  polyhedra: readonly CoordinationPolyhedron[],
): SurfaceMesh {
  let corners = 0;
  for (const p of polyhedra) corners += p.triangles.length;
  const positions = new Float32Array(corners * 3);
  const normals = new Float32Array(corners * 3);
  const indices = new Uint32Array(corners);
  let at = 0;
  for (const p of polyhedra) {
    const vertex = (k: number) => [
      p.vertices[3 * k],
      p.vertices[3 * k + 1],
      p.vertices[3 * k + 2],
    ];
    for (let t = 0; t < p.triangles.length; t += 3) {
      const tri = [0, 1, 2].map((c) => vertex(p.triangles[t + c]));
      const n = normalize(cross(sub(tri[1], tri[0]), sub(tri[2], tri[0])));
      for (const corner of tri) {
        positions.set(corner, at * 3);
        normals.set(n, at * 3);
        indices[at] = at;
        at++;
      }
    }
  }
  return { positions, normals, indices };
}

/** Sides of the prism each edge is drawn as. */
const TUBE_SIDES = 6;

/**
 * The edges of `polyhedra` as thin prisms of `radius` Å, so they keep a
 * world-space width (GPU lines are one pixel wide).
 */
export function polyhedraEdgeMesh(
  polyhedra: readonly CoordinationPolyhedron[],
  radius: number,
): SurfaceMesh {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (const p of polyhedra) {
    for (let e = 0; e < p.edges.length; e += 2) {
      const a = [0, 1, 2].map((c) => p.vertices[3 * p.edges[e] + c]);
      const b = [0, 1, 2].map((c) => p.vertices[3 * p.edges[e + 1] + c]);
      pushTube(a, b, radius, positions, normals, indices);
    }
  }
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    indices: Uint32Array.from(indices),
  };
}

function pushTube(
  a: number[],
  b: number[],
  radius: number,
  positions: number[],
  normals: number[],
  indices: number[],
): void {
  const axis = sub(b, a);
  if (Math.hypot(axis[0], axis[1], axis[2]) === 0) return;
  const dir = normalize(axis);
  const helper = Math.abs(dir[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = normalize(cross(dir, helper));
  const v = cross(dir, u);
  const base = positions.length / 3;
  for (let s = 0; s < TUBE_SIDES; s++) {
    const angle = (2 * Math.PI * s) / TUBE_SIDES;
    const n = [0, 1, 2].map(
      (c) => Math.cos(angle) * u[c] + Math.sin(angle) * v[c],
    );
    for (const end of [a, b]) {
      positions.push(...[0, 1, 2].map((c) => end[c] + radius * n[c]));
      normals.push(...n);
    }
  }
  for (let s = 0; s < TUBE_SIDES; s++) {
    const a0 = base + 2 * s;
    const b0 = a0 + 1;
    const a1 = base + 2 * ((s + 1) % TUBE_SIDES);
    const b1 = a1 + 1;
    indices.push(a0, a1, b0, b0, a1, b1);
  }
}

interface Pair {
  i: number;
  j: number;
  d: number;
  dx: number;
  dy: number;
  dz: number;
}

/**
 * Every atom pair within `cutoff`. Wrapped `x/y/z` (`wrapped`) carry the
 * cell into the search — by minimum image, or through every lattice image
 * when the cell is too thin for one (molrs `imagePairs`); unwrapped
 * `xu/yu/zu` are searched free-boundary, as bond perception does.
 */
function forEachPair(
  frame: Frame,
  wrapped: boolean,
  x: Float64Array,
  y: Float64Array,
  z: Float64Array,
  cutoff: number,
  visit: (pair: Pair) => void,
): void {
  const box = wrapped ? frame.box : undefined;
  if (box && shouldDrawBox(box) && needsImages(box, cutoff)) {
    const searchFrame = positionsFrame(x, y, z, frame);
    const pairs = imagePairs(searchFrame, cutoff);
    try {
      const [i, j, d, disp] = [
        pairs.i(),
        pairs.j(),
        pairs.distance(),
        pairs.disp(),
      ];
      for (let p = 0; p < pairs.count; p++) {
        visit({
          i: i[p],
          j: j[p],
          d: d[p],
          dx: disp[3 * p],
          dy: disp[3 * p + 1],
          dz: disp[3 * p + 2],
        });
      }
    } finally {
      pairs.free();
      searchFrame.free();
    }
    return;
  }
  const searchFrame = positionsFrame(x, y, z, wrapped ? frame : undefined);
  const query = new SpatialNeighborQuery(cutoff, { distSq: true, disp: true });
  let neighbors: ReturnType<SpatialNeighborQuery["build"]> | undefined;
  try {
    neighbors = query.build(searchFrame);
    const iIdx = neighbors.queryPointIndices();
    const jIdx = neighbors.pointIndices();
    const dSq = neighbors.distSq();
    const disp = neighbors.disp();
    if (!dSq || !disp) {
      throw new Error("neighbor table is missing its distSq/disp columns");
    }
    for (let p = 0; p < neighbors.nPairs; p++) {
      visit({
        i: iIdx[p],
        j: jIdx[p],
        d: Math.sqrt(dSq[p]),
        dx: disp[3 * p],
        dy: disp[3 * p + 1],
        dz: disp[3 * p + 2],
      });
    }
  } finally {
    neighbors?.free();
    query.free();
    searchFrame.free();
  }
}

/** A frame of positions only, with `cellFrom`'s box when given. */
function positionsFrame(
  x: Float64Array,
  y: Float64Array,
  z: Float64Array,
  cellFrom: Frame | undefined,
): Frame {
  const frame = new Frame();
  const block = new Block();
  block.set("x", x);
  block.set("y", y);
  block.set("z", z);
  frame.set("atoms", block);
  const box = cellFrom?.box;
  if (box) frame.box = box;
  return frame;
}

function sub(a: number[], b: number[]): number[] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a: number[], b: number[]): number[] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot(a: number[], b: number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalize(a: number[]): number[] {
  const len = Math.hypot(a[0], a[1], a[2]);
  return len > 0 ? [a[0] / len, a[1] / len, a[2] / len] : [0, 0, 0];
}
