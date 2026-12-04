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
import {
  type CoordinationPolyhedron,
  polyhedraEdgeMesh,
  polyhedraFaceMesh,
} from "../algo/coord_polyhedra";
import type { MolvisApp } from "../app";
import { hexToLinearRgb } from "../artist/palette";
import {
  DEFAULT_SURFACE_DRAW_STYLE,
  type SurfaceDrawStyle,
} from "../artist/surface/surface_mesh_renderer";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { PipelineContext } from "../pipeline/types";
import {
  type ProjectParams,
  type ProjectParamsCarrier,
  readNumber,
} from "../project/params";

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
  private _app: MolvisApp | null = null;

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

  getCacheKey(): string {
    return `${super.getCacheKey()}:${JSON.stringify(this._style)}`;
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
    this._app = context.app;
    const layer = context.app.artist.surfaceLayer(this.id);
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
          context.app.styleManager.getAtomStyle(element).color,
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

  applyVisibility(app: MolvisApp, visible: boolean): void {
    app.artist.surfaceLayer(this.id).setVisible(visible);
  }

  onRemoved(): void {
    this._app?.artist.releaseSurfaceLayer(this.id);
    this._app = null;
  }
}
