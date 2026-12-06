import { Selection } from "@molcrafts/molvis-core/molrs";
import type { RepresentationStyle } from "../artist/representation";

/** How a layer paints its atoms over the representation's own colours. */
export interface LayerStyle {
  /** `#RRGGBB` for every atom (and the bonds between them). */
  readonly color?: string;
  /** Alpha in [0.02, 1]. */
  readonly opacity?: number;
}

/**
 * One way of drawing some of an object's atoms. Layers draw on top of the
 * object's default drawing (its pipeline's Draw steps), so an atom any
 * layer selects is drawn once more, in that layer's representation.
 */
export interface RepresentationLayer {
  readonly id: string;
  readonly name: string;
  /** molrs selection-language expression; `null` selects every atom. */
  readonly selection: string | null;
  readonly representation: RepresentationStyle;
  readonly style: LayerStyle;
  readonly visible: boolean;
}

export type LayerSpec = Pick<
  RepresentationLayer,
  "name" | "selection" | "representation"
> & {
  readonly style?: LayerStyle;
  readonly visible?: boolean;
};

export type LayerPatch = Partial<Omit<RepresentationLayer, "id">>;

/** Throws molrs' `SelectError` when `expression` does not parse. */
function checkSelection(expression: string | null): void {
  if (expression === null) return;
  new Selection(expression).free();
}

/** An object's representation layers, in drawing order. */
export class RepresentationLayers {
  private layers: readonly RepresentationLayer[] = [];
  private nextSerial = 1;

  list(): readonly RepresentationLayer[] {
    return this.layers;
  }

  get(id: string): RepresentationLayer | undefined {
    return this.layers.find((layer) => layer.id === id);
  }

  /** Append a layer. Throws when its selection does not parse. */
  add(spec: LayerSpec): RepresentationLayer {
    checkSelection(spec.selection);
    const layer: RepresentationLayer = {
      id: `layer-${this.nextSerial++}`,
      name: spec.name,
      selection: spec.selection,
      representation: spec.representation,
      style: spec.style ?? {},
      visible: spec.visible ?? true,
    };
    this.layers = [...this.layers, layer];
    return layer;
  }

  /** Replace some of a layer's fields. Throws on an unknown id. */
  update(id: string, patch: LayerPatch): RepresentationLayer {
    const current = this.get(id);
    if (!current) throw new Error(`No representation layer ${id}`);
    if (patch.selection !== undefined) checkSelection(patch.selection);
    const next: RepresentationLayer = { ...current, ...patch, id };
    this.layers = this.layers.map((layer) => (layer.id === id ? next : layer));
    return next;
  }

  /** Drop a layer; `false` when there is none with this id. */
  remove(id: string): boolean {
    const kept = this.layers.filter((layer) => layer.id !== id);
    const removed = kept.length !== this.layers.length;
    this.layers = kept;
    return removed;
  }
}
