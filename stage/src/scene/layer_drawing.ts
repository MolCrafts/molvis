import { Color3 } from "@babylonjs/core";
import type { Frame } from "@molcrafts/molvis-core/molrs";
import { Artist, type ArtistOwner } from "../artist";
import type { RepresentationStyle } from "../artist/representation";
import {
  COLOR_OVERRIDE_B,
  COLOR_OVERRIDE_G,
  COLOR_OVERRIDE_R,
} from "../color_override_keys";
import type { ModifierPipeline } from "../pipeline/pipeline";
import { SelectionMask } from "../pipeline/types";
import { SceneIndex } from "../scene_index";
import type { MolecularObject, SceneServices } from "./molecular_object";
import type { RepresentationLayer } from "./representation_layers";

/** Rows of `frame`'s atoms a layer selects, in row order. */
function layerRows(
  frame: Frame,
  selection: string | null,
  named: ReadonlyMap<string, SelectionMask>,
): Uint32Array {
  if (selection === null) {
    const count = frame.get("atoms").nRows;
    return Uint32Array.from({ length: count }, (_, i) => i);
  }
  return Uint32Array.from(
    SelectionMask.byExpression(frame, selection, named).getIndices(),
  );
}

/** Paint every atom of `part` in `hex` (linear RGB override columns). */
function paint(part: Frame, hex: string): void {
  const atoms = part.get("atoms");
  const color = Color3.FromHexString(hex).toLinearSpace();
  const fill = (value: number) => new Float64Array(atoms.nRows).fill(value);
  atoms.set(COLOR_OVERRIDE_R, fill(color.r));
  atoms.set(COLOR_OVERRIDE_G, fill(color.g));
  atoms.set(COLOR_OVERRIDE_B, fill(color.b));
}

/**
 * The meshes one representation layer draws into: its own SceneIndex and
 * Artist, hung under the object's transform, painting the layer's subset
 * of the object's frame in the layer's representation.
 */
export class LayerDrawing implements ArtistOwner {
  readonly sceneIndex = new SceneIndex();
  readonly artist: Artist;
  private layer: RepresentationLayer;
  /** The subset last drawn; the SceneIndex reads atoms back from it. */
  private part: Frame | null = null;

  constructor(
    private readonly object: MolecularObject,
    layer: RepresentationLayer,
  ) {
    this.layer = layer;
    this.artist = new Artist(this);
  }

  get services(): SceneServices {
    return this.object.services;
  }

  get root() {
    return this.object.root;
  }

  get pipeline(): ModifierPipeline {
    return this.object.pipeline;
  }

  representation(): RepresentationStyle {
    return this.layer.representation;
  }

  /** Redraw `layer` (its current state) from the object's frame. */
  async draw(frame: Frame, layer: RepresentationLayer): Promise<void> {
    this.layer = layer;
    if (!layer.visible || !frame.has("atoms")) {
      this.artist.atomMesh.setEnabled(false);
      this.artist.bondMesh.setEnabled(false);
      return;
    }
    const rows = layerRows(
      frame,
      layer.selection,
      this.object.selections.masks(frame),
    );
    const part = frame.subset("atoms", rows);
    if (layer.style.color) paint(part, layer.style.color);
    // A full pass: the topology is the pass's, not a layer's.
    this.sceneIndex.topology.clear();
    await this.artist.drawAtoms(part);
    await this.artist.drawBonds(part);
    this.artist.applySceneIndexToMeshes();
    if (layer.style.opacity !== undefined) {
      this.artist.setGlobalOpacity(layer.style.opacity);
    }
    // Only now is the previous subset no longer read.
    this.part?.free();
    this.part = part;
  }

  dispose(): void {
    this.artist.dispose();
    this.part?.free();
    this.part = null;
  }
}
