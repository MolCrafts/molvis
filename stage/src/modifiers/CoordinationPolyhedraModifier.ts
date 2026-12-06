/**
 * **Coordination polyhedra** — the draw companion of `Create bonds`.
 *
 * `Create bonds` with element-pair specs (VESTA's "Search A2 bonded to A1")
 * publishes a polyhedron around every A1 atom of a spec with `polyhedra` set
 * (`context.polyhedra`, keyed by the producer's id). This step paints them
 * the VESTA way (manual §12.1.4): filled faces in the central atom's element
 * colour at a chosen opacity, and the edges as thin tubes. Atoms and bonds
 * stay shown — VESTA's default "atoms, bonds and polyhedra" style.
 *
 * It finds its producer through `sourceOwnerId`, which the pipeline sets
 * when it attaches the companion and which project load remaps. A selection
 * scope limits the polyhedra to selected centres.
 */

import type { Frame } from "@molcrafts/molvis-core/molrs";
import type { SurfaceMesh } from "../algo/surface_mesh";
import { hexToLinearRgb } from "../artist/palette";
import {
  DEFAULT_SURFACE_DRAW_STYLE,
  type SurfaceDrawStyle,
} from "../artist/surface/surface_mesh_renderer";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type {
  CoordinationPolyhedron,
  PipelineContext,
} from "../pipeline/types";
import {
  type ProjectParams,
  type ProjectParamsCarrier,
  readNumber,
} from "../project/params";
import type { MolecularObject } from "../scene/molecular_object";

/** How the polyhedra look. */
export interface PolyhedraStyle {
  /** Face opacity, 0 (invisible) to 1 (opaque) — VESTA's 0–255 scaled. */
  opacity: number;
  /** Draw the polyhedron edges. */
  showEdges: boolean;
  /** Edge width in Å. */
  edgeWidth: number;
  /** Edge colour, `#RRGGBB`. */
  edgeColor: string;
}

export const DEFAULT_POLYHEDRA_STYLE: Readonly<PolyhedraStyle> = {
  opacity: 0.6,
  showEdges: true,
  edgeWidth: 0.04,
  edgeColor: "#333333",
};

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

export class CoordinationPolyhedraModifier
  extends BaseModifier
  implements ProjectParamsCarrier
{
  static readonly NAME = "Coordination polyhedra";

  private _style: PolyhedraStyle = { ...DEFAULT_POLYHEDRA_STYLE };
  private _object: MolecularObject | null = null;

  constructor(id = "coord-polyhedra-default") {
    super(
      id,
      CoordinationPolyhedraModifier.NAME,
      new Set([ModifierCapability.Draws, ModifierCapability.ConsumesSelection]),
    );
  }

  get style(): PolyhedraStyle {
    return { ...this._style };
  }

  /** Change part of the style. Throws on a value it cannot draw. */
  setStyle(patch: Partial<PolyhedraStyle>): void {
    const next = { ...this._style, ...patch };
    if (!(next.opacity >= 0 && next.opacity <= 1)) {
      throw new Error(
        `Coordination polyhedra: opacity must be in [0, 1], got ${next.opacity}`,
      );
    }
    if (!(next.edgeWidth >= 0) || !Number.isFinite(next.edgeWidth)) {
      throw new Error(
        `Coordination polyhedra: edge width must be ≥ 0 Å, got ${next.edgeWidth}`,
      );
    }
    if (!HEX_COLOR.test(next.edgeColor)) {
      throw new Error(
        `Coordination polyhedra: edge colour must be #RRGGBB, got ${next.edgeColor}`,
      );
    }
    this._style = next;
  }

  toProjectParams(): ProjectParams {
    return { ...this._style };
  }

  /** Untrusted input: invalid fields keep their current value. */
  fromProjectParams(params: ProjectParams): void {
    const opacity = readNumber(params.opacity, this._style.opacity);
    const edgeWidth = readNumber(params.edgeWidth, this._style.edgeWidth);
    this._style = {
      opacity: opacity >= 0 && opacity <= 1 ? opacity : this._style.opacity,
      showEdges:
        typeof params.showEdges === "boolean"
          ? params.showEdges
          : this._style.showEdges,
      edgeWidth: edgeWidth >= 0 ? edgeWidth : this._style.edgeWidth,
      edgeColor:
        typeof params.edgeColor === "string" && HEX_COLOR.test(params.edgeColor)
          ? params.edgeColor
          : this._style.edgeColor,
    };
  }

  /** The polyhedra this step paints for `context`: its producer's, scoped. */
  shownPolyhedra(context: PipelineContext): CoordinationPolyhedron[] {
    const owner = this.sourceOwnerId;
    const all = owner ? (context.polyhedra.get(owner) ?? []) : [];
    const selection = context.currentSelection;
    if (selection.isAll()) return [...all];
    return all.filter((p) => selection.isSelected(p.center));
  }

  apply(input: Frame, context: PipelineContext): Frame {
    this._object = context.object;
    const layer = context.object.artist.surfaceLayer(this.id);
    layer.dispose();
    const shown = this.shownPolyhedra(context);
    if (shown.length === 0) return input;

    const byElement = new Map<string, CoordinationPolyhedron[]>();
    for (const p of shown) {
      const group = byElement.get(p.element);
      if (group) group.push(p);
      else byElement.set(p.element, [p]);
    }
    // Linear colours, lit in linear space and encoded sRGB on output — the
    // atom impostors' pipeline, so a face matches its centre atom.
    const faces: SurfaceDrawStyle = {
      ...DEFAULT_SURFACE_DRAW_STYLE,
      finish: "solid",
      opacity: this._style.opacity,
      linearRgb: true,
    };
    if (this._style.opacity > 0) {
      for (const [element, group] of byElement) {
        // VESTA: a polyhedron takes its central atom's colour.
        const color = hexToLinearRgb(
          context.object.services.styleManager.getAtomStyle(element).color,
        );
        layer.add(
          `polyhedra_${element}#${this.id}`,
          polyhedraFaceMesh(group),
          color,
          { ...faces, color },
        );
      }
    }
    if (this._style.showEdges && this._style.edgeWidth > 0) {
      const color = hexToLinearRgb(this._style.edgeColor);
      layer.add(
        `polyhedra_edges#${this.id}`,
        polyhedraEdgeMesh(shown, this._style.edgeWidth / 2),
        color,
        { ...faces, color, opacity: 1 },
      );
    }
    layer.setVisible(true);
    return input;
  }

  applyVisibility(object: MolecularObject, visible: boolean): void {
    object.artist.surfaceLayer(this.id).setVisible(visible);
  }

  onRemoved(): void {
    this._object?.artist.releaseSurfaceLayer(this.id);
    this._object = null;
  }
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

function normalize(a: number[]): number[] {
  const len = Math.hypot(a[0], a[1], a[2]);
  return len > 0 ? [a[0] / len, a[1] / len, a[2] / len] : [0, 0, 0];
}
