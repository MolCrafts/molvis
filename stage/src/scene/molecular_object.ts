import {
  type Camera,
  type Scene,
  TransformNode,
  Vector3,
} from "@babylonjs/core";
import type { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { Artist, type ArtistOwner } from "../artist";
import type { RepresentationStyle } from "../artist/representation";
import type { StyleManager } from "../artist/style_manager";
import type { EventEmitter, MolvisEventMap } from "../events";
import { Highlighter } from "../highlighter";
import { viewAtomCoords } from "../io/atom_coords";
import type { OverlayManager } from "../overlays/overlay_manager";
import { atomIdentities } from "../pipeline/atom_identity";
import { applyAutoAttach } from "../pipeline/auto_attach";
import type { DataSource } from "../pipeline/data_source";
import { DrawBondModifier } from "../pipeline/draw_bond";
import { ModifierPipeline, PipelineEvents } from "../pipeline/pipeline";
import type { FrameChangeKind, PipelineContext } from "../pipeline/types";
import { SceneIndex } from "../scene_index";
import { SelectionManager } from "../selection_manager";
import {
  captureStructuralSelectionSnapshot,
  identitiesOfDrawnAtoms,
  reconcileSelectionAfterStructuralUpdate,
  type StructuralSelectionSnapshot,
} from "../selection_reconciler";
import type { Settings } from "../settings";
import { System } from "../system";
import { LayerDrawing } from "./layer_drawing";
import {
  type NamedSelection,
  NamedSelections,
  renameReference,
} from "./named_selections";
import { RepresentationLayers } from "./representation_layers";

/**
 * What every object in one canvas shares: the Babylon scene and camera, the
 * style and settings, the event bus and the overlay layer. `MolvisApp`
 * satisfies it structurally.
 */
export interface SceneServices {
  readonly world: {
    readonly scene: Scene;
    readonly camera: Camera;
    renderOnce(): void;
    readonly picker?: { readonly isPicking: boolean };
  };
  readonly styleManager: StyleManager;
  readonly events: EventEmitter<MolvisEventMap>;
  readonly overlayManager: OverlayManager;
  readonly settings: Pick<Settings, "getLighting" | "getEffects">;
  readonly config: { readonly useRightHandedSystem?: boolean };
}

/** Parts an object can adopt instead of creating its own. */
export interface MolecularObjectParts {
  readonly system?: System;
  readonly pipeline?: ModifierPipeline;
  readonly sceneIndex?: SceneIndex;
}

/** One render pass: the frame the pipeline produced and its context. */
export interface ObjectRender {
  readonly frame: Frame;
  readonly context: PipelineContext;
}

/**
 * One molecular object in the scene: its data sources and modifier branch
 * (`pipeline`), its playhead (`system`), its render layers (`sceneIndex`,
 * `artist`) and the transform node every layer hangs under (`root`).
 *
 * Objects share {@link SceneServices}; nothing else. Moving `root` moves
 * the object, disabling it hides the object, and two objects never write
 * into each other's layers.
 */
export class MolecularObject implements ArtistOwner {
  readonly root: TransformNode;
  readonly system: System;
  readonly pipeline: ModifierPipeline;
  readonly sceneIndex: SceneIndex;
  readonly artist: Artist;
  /** Selected atoms and bonds, by this object's atom and bond ids. */
  readonly selection: SelectionManager;
  /** Tints this object's layers for its selection and hover preview. */
  readonly highlighter: Highlighter;
  /** Extra drawings of selected atoms, over the pipeline's default one. */
  readonly layers = new RepresentationLayers();
  /** Named selections `$name` refers to in this object's expressions. */
  readonly selections = new NamedSelections();
  private readonly drawings = new Map<string, LayerDrawing>();

  constructor(
    readonly id: string,
    public name: string,
    readonly services: SceneServices,
    parts: MolecularObjectParts = {},
  ) {
    this.root = new TransformNode(`object:${id}`, services.world.scene);
    this.system = parts.system ?? new System(services.events);
    this.pipeline = parts.pipeline ?? new ModifierPipeline();
    this.sceneIndex = parts.sceneIndex ?? new SceneIndex();
    this.artist = new Artist(this);
    this.selection = new SelectionManager(this.sceneIndex);
    this.highlighter = new Highlighter(this);
    this.selection.on("selection-change", (state) => {
      this.highlighter.highlightSelection(state);
      this.artist.refreshSelectionLabels();
    });
  }

  /** The default drawing's representation: the scene's global one. */
  representation(): RepresentationStyle {
    return this.services.styleManager.getRepresentation();
  }

  /**
   * Rename a named selection, following every `$reference` to it in the
   * object's other selections and its layers.
   */
  renameSelection(id: string, name: string): NamedSelection {
    const from = this.selections.get(id)?.name;
    const renamed = this.selections.rename(id, name);
    if (from === undefined || from === name) return renamed;
    for (const layer of this.layers.list()) {
      if (layer.selection === null) continue;
      const selection = renameReference(layer.selection, from, name);
      if (selection !== layer.selection) {
        this.layers.update(layer.id, { selection });
      }
    }
    return renamed;
  }

  /**
   * Name the current selection: a fixed list of the selected atoms'
   * identities, so it keeps naming them as rows shift under later edits.
   */
  nameSelection(name: string): NamedSelection {
    const atoms = identitiesOfDrawnAtoms(
      this.drawnAtoms(),
      this.selection.getSelectedAtomIds(),
    );
    return this.selections.create(name, {
      kind: "atoms",
      atoms: [...new Set(atoms)].sort((a, b) => a - b),
    });
  }

  /** The selection, by atom identity, before a structural update. */
  captureSelection(): StructuralSelectionSnapshot {
    return captureStructuralSelectionSnapshot(
      this.selection,
      this.drawnAtoms(),
    );
  }

  /** Put a {@link captureSelection} back on the atoms now drawn. */
  restoreSelection(snapshot: StructuralSelectionSnapshot): void {
    reconcileSelectionAfterStructuralUpdate(
      this.selection,
      snapshot,
      this.drawnAtoms(),
    );
  }

  /**
   * The drawn atoms' identities and world positions (xyz per atom, this
   * object's transform applied); empty before the first render.
   */
  worldAtoms(): { identities: number[]; positions: Float64Array } {
    const atoms = this.drawnAtoms();
    const coords = atoms ? viewAtomCoords(atoms) : undefined;
    if (!atoms || !coords) {
      return { identities: [], positions: new Float64Array() };
    }
    const count = atoms.nRows;
    // Copy out of WASM memory before any further WASM call can grow it.
    const local = new Float64Array(count * 3);
    for (let i = 0; i < count; i++) {
      local[3 * i] = coords.x[i];
      local[3 * i + 1] = coords.y[i];
      local[3 * i + 2] = coords.z[i];
    }
    const identities = atomIdentities(atoms);
    const world = this.root.computeWorldMatrix(true);
    const point = new Vector3();
    const positions = new Float64Array(count * 3);
    for (let i = 0; i < count; i++) {
      Vector3.TransformCoordinatesFromFloatsToRef(
        local[3 * i],
        local[3 * i + 1],
        local[3 * i + 2],
        world,
        point,
      );
      positions[3 * i] = point.x;
      positions[3 * i + 1] = point.y;
      positions[3 * i + 2] = point.z;
    }
    return { identities, positions };
  }

  /** The atoms block of the frame the default drawing shows. */
  private drawnAtoms(): Block | null {
    return this.sceneIndex.metaRegistry.atoms.frameBlock;
  }

  /** The meshes a representation layer drew, after a {@link render}. */
  layerDrawing(id: string): LayerDrawing | undefined {
    return this.drawings.get(id);
  }

  get visible(): boolean {
    return this.root.isEnabled(false);
  }

  set visible(value: boolean) {
    this.root.setEnabled(value);
  }

  /**
   * Add a data source and the draw modifiers its first frame calls for.
   * The first source also becomes the object's playhead trajectory.
   */
  async addSource(source: DataSource): Promise<void> {
    const first = this.pipeline.sources().length === 0;
    this.pipeline.addSource(source);
    await source.preload(0);
    if (first) await this.system.setTrajectory(source.trajectory);
    applyAutoAttach(this.pipeline, source.cachedFrame, undefined, source);
  }

  /**
   * Run the object's pipeline at its playhead and flush the layers it
   * registered to the GPU.
   */
  async render(
    changeKind: FrameChangeKind = "full",
    composed?: Frame,
  ): Promise<ObjectRender> {
    if (changeKind === "full") {
      // The rebuild replaces every color buffer the saved originals index.
      this.highlighter.discardSavedOriginals();
      // The pass owns the topology's lifetime, not the layers: Draw order is
      // the pipeline's (Bonds auto-attaches ahead of Particles), so a layer
      // that reset it would wipe whichever half registered first.
      this.sceneIndex.topology.clear();
    }

    let context: PipelineContext | null = null;
    const capture = ({ context: c }: { context: PipelineContext }) => {
      context = c;
    };
    this.pipeline.on(PipelineEvents.COMPUTED, capture);
    let frame: Frame;
    try {
      frame = await this.pipeline.compute(
        this.system.trajectory.currentIndex,
        this,
        changeKind,
        composed,
      );
    } finally {
      this.pipeline.off(PipelineEvents.COMPUTED, capture);
    }

    // Disabling Bonds hides the mesh but the scene still owns its edges:
    // keep them in line with the new rows for edits and re-enabling.
    if (changeKind === "full") {
      const bonds = this.pipeline
        .modifiers()
        .find((m): m is DrawBondModifier => m instanceof DrawBondModifier);
      if (bonds && !bonds.enabled && bonds.matches(frame)) {
        await this.artist.drawBonds(frame, { radii: bonds.radius });
      }
    }
    this.artist.applySceneIndexToMeshes();
    // After applySceneIndexToMeshes: it enables every layer holding data,
    // which would undo a disabled Draw modifier's hide.
    for (const modifier of this.pipeline.modifiers()) {
      modifier.applyVisibility(this, modifier.enabled);
    }
    this.artist.applySliceMaskIfPresent(frame);
    // The pipeline does not absorb the edit pool: dirty stays while an edit
    // overlay exists, or hasUnsavedChanges would report a clean canvas.
    const meta = this.sceneIndex.metaRegistry;
    if (
      [meta.atoms, meta.bonds].every(
        (source) => source.edits.size === 0 && source.deleted.size === 0,
      )
    ) {
      this.sceneIndex.markAllSaved();
    }
    if (changeKind === "full") {
      // Fresh impostor colors are on the GPU: tint the selection over them.
      this.highlighter.invalidateAndRebuild();
    }
    await this.drawLayers(frame);
    if (context === null) {
      throw new Error(`Object ${this.id}: the pipeline produced no context`);
    }
    return { frame, context };
  }

  /** Bring the layer drawings in line with {@link layers} over `frame`. */
  private async drawLayers(frame: Frame): Promise<void> {
    const live = new Set(this.layers.list().map((layer) => layer.id));
    for (const [id, drawing] of this.drawings) {
      if (live.has(id)) continue;
      drawing.dispose();
      this.drawings.delete(id);
    }
    for (const layer of this.layers.list()) {
      let drawing = this.drawings.get(layer.id);
      if (!drawing) {
        drawing = new LayerDrawing(this, layer);
        this.drawings.set(layer.id, drawing);
      }
      await drawing.draw(frame, layer);
    }
  }

  dispose(): void {
    for (const drawing of this.drawings.values()) drawing.dispose();
    this.drawings.clear();
    this.highlighter.dispose();
    this.artist.dispose();
    this.pipeline.clear();
    this.root.dispose();
  }
}
