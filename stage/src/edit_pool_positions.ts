import { Vector3 } from "@babylonjs/core";
import type { Frame } from "@molcrafts/molvis-core/molrs";
import {
  bondDisplacements,
  buildSubBondInstanceBuffers,
  eachBondPlacement,
  reservedPlacementCount,
} from "./artist/bond_buffer";
import type { BondOrderMode } from "./artist/representation";
import type { AtomMeta, BondMeta } from "./entity_source";
import { displayBondOrder } from "./utils/bond_order";

/**
 * @file Edit-pool position writing and the one-shot GPU upload tick.
 *
 * @description
 * The single legal write path for "an atom moved" on the live scene:
 * resolve logical id -> render index, rewrite **only** the translation and
 * xyz slots of the impostor buffers, mark those two buffers dirty, rebuild
 * every incident bond once, then upload once. Extracted verbatim from
 * {@link ManipulateMode}'s former private writers (spec
 * `optimize-staging-01-positions`); the drag path is merely the first caller.
 *
 * **Units.** Every coordinate crossing this module — `writeAtom`'s `x`/`y`/`z`,
 * atom `meta.position`, bond `start`/`end`, and the bond radius taken from
 * {@link BondRadiusSource} — is in angstrom (Å), the scene's world unit. No
 * scaling happens here.
 *
 * **Deliberate non-calls.** {@link EditPoolPositions} never calls
 * `SceneIndex.registerAtomFrame`, `ImpostorState.setFrameData`, or
 * `Pipeline.applyPipeline`. The first two reset `frameOffset` and wipe the
 * edit pool — every id this module just resolved would dangle — and the third
 * recomputes the frame from its sources, discarding the in-flight edit. A
 * position write is a buffer patch, never a scene rebuild.
 *
 * Collaborators enter as narrow structural protocols (never the concrete
 * `SceneIndex` / `MolvisApp`) so both classes are unit-testable with plain
 * fakes.
 */

/** One impostor buffer: its backing float storage plus per-instance stride. */
interface ImpostorBuffer {
  data: Float32Array;
  stride: number;
}

/**
 * The slice of `ImpostorState` a position write touches: the mesh identity, the
 * raw CPU buffers, the logical-id -> render-index map, and the partial dirty
 * lane.
 */
interface ImpostorPositionTarget {
  readonly mesh: { readonly uniqueId: number };
  readonly buffers: Map<string, ImpostorBuffer>;
  renderIndicesForLogicalId(id: number): number[];
  markDirty(...names: string[]): void;
}

/** Meta lookup for one entity kind; `null` and `undefined` both mean absent. */
interface MetaLookup<T> {
  getMeta(id: number): T | null | undefined;
}

/** The bond graph queries a position write needs — no mutation. */
interface BondTopology {
  incident(atomId: number): number[];
  endpoints(bondId: number): [number, number] | undefined;
}

/**
 * The narrow `SceneIndex` surface {@link EditPoolPositions} drives. Typed
 * structurally so the unit tests can pass fakes; the real `SceneIndex`
 * satisfies it as-is.
 */
export interface EditPoolScene {
  readonly meshRegistry: {
    getAtomState(): ImpostorPositionTarget | null;
    getBondState(): ImpostorPositionTarget | null;
  };
  readonly metaRegistry: {
    readonly atoms: MetaLookup<AtomMeta>;
    readonly bonds: MetaLookup<BondMeta> & { readonly frame?: Frame | null };
  };
  readonly topology: BondTopology;
  updateAtom(
    meshId: number,
    atomId: number,
    meta: Partial<Omit<AtomMeta, "type">>,
    bufferUpdates?: Map<string, Float32Array>,
  ): void;
  updateBond(
    meshId: number,
    bondId: number,
    meta: Partial<Omit<BondMeta, "type">>,
    bufferUpdates?: Map<string, Float32Array>,
  ): void;
  bondPlaneAxis(
    atomId1: number,
    position1: Vector3,
    atomId2: number,
    position2: Vector3,
    direction: Vector3,
    out: Vector3,
  ): void;
}

/** Displayed stick count and radius for rebuilt bonds. */
export interface BondRadiusSource {
  getBondStyle(sticks: number): { radius: number };
  getRepresentation?(): { bondOrderMode: BondOrderMode };
}

interface LiveBond {
  id: number;
  atom1: number;
  atom2: number;
  p1: Vector3;
  p2: Vector3;
}

/** Fallback bond radius (Å) when a bond has no meta to style from. */
const FALLBACK_BOND_RADIUS = 0.1;

/**
 * Writes atom positions into the live edit pool's CPU impostor buffers.
 *
 * @description
 * Construct once per attach (never per frame), then per gesture tick:
 * `writeAtom` every moved atom, `refreshBondsAround` their ids once, and let
 * a {@link ScenePaintTick} upload. Nothing here touches the GPU, the frame
 * data, or the pipeline — see the file docstring for the non-call list.
 *
 * @example
 * ```ts
 * const positions = new EditPoolPositions(world.sceneIndex, app.styleManager);
 * for (const [atomId, p] of moved) positions.writeAtom(atomId, p.x, p.y, p.z);
 * positions.refreshBondsAround(moved.keys());
 * paintTick.flush();
 * ```
 */
export class EditPoolPositions {
  /**
   * @param scene Live scene registry (meshes, meta, topology) to write into.
   * @param bondStyles Source of bond stick radii (Å) for rebuilt bonds.
   */
  constructor(
    private readonly scene: EditPoolScene,
    private readonly bondStyles: BondRadiusSource,
  ) {}

  /**
   * Move one atom to (`x`, `y`, `z`), rewriting **position only**.
   *
   * @description
   * The render row comes from `renderIndicesForLogicalId` — after any
   * atom add/remove the edit pool's id -> row mapping is no longer the
   * identity, so a raw id would corrupt an unrelated instance. Matrix scale
   * (`matrix[0/5/10]`) and instance radius (`instanceData[3]`) are left
   * untouched, so dragging never resizes an atom.
   *
   * Meta is refreshed through `updateAtom` **without** a `bufferUpdates`
   * argument on purpose: passing buffer maps routes into `updateMulti`, whose
   * `markAllDirty` re-uploads the color buffers and wipes the selection
   * highlight mid-drag. Only `matrix` and `instanceData` are marked dirty here.
   *
   * Does not touch bonds and does not upload — batch atoms, then call
   * {@link refreshBondsAround} once, then {@link ScenePaintTick.flush} once.
   *
   * @param atomId Logical atom id (frame segment or edit pool).
   * @param x New x coordinate, Å.
   * @param y New y coordinate, Å.
   * @param z New z coordinate, Å.
   * @returns Nothing; an unmapped `atomId` is a silent no-op.
   */
  writeAtom(atomId: number, x: number, y: number, z: number): void {
    const atomState = this.scene.meshRegistry.getAtomState();
    if (!atomState) return;
    const meshId = atomState.mesh.uniqueId;

    const indices = atomState.renderIndicesForLogicalId(atomId);
    const idx = indices[0];
    if (idx === undefined) return;

    const matDesc = atomState.buffers.get("matrix");
    const dataDesc = atomState.buffers.get("instanceData");
    if (!matDesc || !dataDesc) return;

    // Slots 12..14 are the translation column of the column-major instance
    // matrix; 0/5/10 hold the scale and are deliberately skipped.
    const m = idx * matDesc.stride;
    matDesc.data[m + 12] = x;
    matDesc.data[m + 13] = y;
    matDesc.data[m + 14] = z;

    // instanceData packs (x, y, z, radius) — write xyz, keep the radius.
    const d = idx * dataDesc.stride;
    dataDesc.data[d] = x;
    dataDesc.data[d + 1] = y;
    dataDesc.data[d + 2] = z;

    atomState.markDirty("matrix", "instanceData");

    this.scene.updateAtom(meshId, atomId, { position: { x, y, z } });
  }

  /**
   * Rebuild every bond incident to `atomIds`, each bond exactly once.
   *
   * @description
   * Ids are collected into a set first, so a bond whose two endpoints both
   * moved is rebuilt once per tick rather than once per endpoint. Endpoint
   * positions are read from atom meta, which {@link writeAtom} has already
   * updated — this must therefore run **after** every atom write of the
   * current tick.
   *
   * @param atomIds Logical ids of the atoms that moved this tick.
   * @returns Nothing.
   */
  refreshBondsAround(atomIds: Iterable<number>): void {
    const bondIds = new Set<number>();
    for (const atomId of atomIds) {
      for (const bondId of this.scene.topology.incident(atomId)) {
        bondIds.add(bondId);
      }
    }
    this.refreshBonds(bondIds);
  }

  refreshBond(bondId: number): void {
    this.refreshBonds([bondId]);
  }

  private refreshBonds(ids: Iterable<number>): void {
    const state = this.scene.meshRegistry.getBondState();
    if (!state) return;
    const { atoms, bonds } = this.scene.metaRegistry;
    const rows: LiveBond[] = [];
    for (const id of ids) {
      const endpoints = this.scene.topology.endpoints(id);
      if (!endpoints) continue;
      const [atom1, atom2] = endpoints;
      const a = atoms.getMeta(atom1)?.position;
      const b = atoms.getMeta(atom2)?.position;
      if (!a || !b) continue;
      rows.push({
        id,
        atom1,
        atom2,
        p1: new Vector3(a.x, a.y, a.z),
        p2: new Vector3(b.x, b.y, b.z),
      });
    }
    if (!rows.length) return;

    // The frame owns the cell and image columns, but the endpoints of an
    // in-flight edit live in SceneIndex. Batch them for a single Box.delta.
    const frame = bonds.frame;
    const box = frame?.box;
    let displacements: Float64Array | undefined;
    if (frame && box) {
      try {
        const a = new Float64Array(rows.length * 3);
        const b = new Float64Array(a.length);
        for (const [i, { p1, p2 }] of rows.entries()) {
          a.set(p1.asArray(), 3 * i);
          b.set(p2.asArray(), 3 * i);
        }
        displacements = bondDisplacements(
          box,
          frame.get("bonds"),
          a,
          b,
          new Float64Array(a.length),
          rows.map((row) => row.id),
        );
      } finally {
        box.free();
      }
    }
    for (const [index, row] of rows.entries()) {
      this.writeBond(state, row, displacements, index);
    }
  }

  private writeBond(
    state: ImpostorPositionTarget,
    row: LiveBond,
    displacements: Float64Array | undefined,
    index: number,
  ): void {
    const { id, atom1, atom2, p1, p2 } = row;
    const meta = this.scene.metaRegistry.bonds.getMeta(id);
    const order =
      meta && this.bondStyles.getRepresentation?.().bondOrderMode !== "single"
        ? displayBondOrder(meta.bondType, meta.bondNumber)
        : 1;
    // Match the actual slots, including those promoted from the frame.
    // A single-stick representation must never overwrite the next bond.
    const slots = state.renderIndicesForLogicalId(id).length;
    const sticks = Math.min(order, slots || order);
    const reserveImage = reservedPlacementCount(slots, sticks) === 2;
    const radius = meta
      ? this.bondStyles.getBondStyle(sticks).radius
      : FALLBACK_BOND_RADIUS;
    const updates = new Map<string, Float32Array>();
    const placeholder = new Float32Array(4);
    const axis = new Vector3();
    eachBondPlacement(
      p1,
      p2,
      reserveImage ? displacements : undefined,
      index,
      reserveImage,
      (second, start, end) => {
        const dir = end.subtract(start);
        if (dir.length() > 1e-8) dir.normalize();
        else dir.set(0, 1, 0);
        if (sticks > 1)
          this.scene.bondPlaneAxis(atom1, p1, atom2, p2, dir, axis);
        const { buffers } = buildSubBondInstanceBuffers(
          start,
          end,
          sticks,
          radius,
          placeholder,
          placeholder,
          0,
          axis,
        );
        for (const name of ["matrix", "instanceData0", "instanceData1"]) {
          const data = buffers.get(name);
          if (!data) continue;
          if (!reserveImage) updates.set(name, data);
          else if (!second) {
            const both = new Float32Array(data.length * 2);
            both.set(data);
            updates.set(name, both);
          } else updates.get(name)?.set(data, data.length);
        }
      },
    );
    this.scene.updateBond(
      state.mesh.uniqueId,
      id,
      {
        start: { x: p1.x, y: p1.y, z: p1.z },
        end: { x: p2.x, y: p2.y, z: p2.z },
      },
      updates,
    );
  }
}

/** Uploads the scene's dirty impostor buffers to the GPU. */
export interface SceneMeshPainter {
  applySceneIndexToMeshes(): void;
}

/** Flags the scene as holding uncommitted edits. */
export interface SceneDirtyMarker {
  markAllUnsaved(): void;
}

/** Re-derives the selection highlight overlay from current buffers. */
export interface HighlightInvalidator {
  invalidateAndRebuild(): void;
}

/**
 * One GPU upload for a batch of edit-pool writes.
 *
 * @description
 * {@link EditPoolPositions} only mutates CPU arrays and dirty flags; without a
 * `flush` the canvas never moves. Construct once per attach and call once per
 * gesture tick, after all atom writes and bond rebuilds.
 *
 * @example
 * ```ts
 * const paintTick = new ScenePaintTick(app.artist, world.sceneIndex, world.highlighter);
 * paintTick.flush();
 * ```
 */
export class ScenePaintTick {
  /**
   * @param painter Uploader for dirty impostor buffers.
   * @param scene Dirty-state owner, flagged unsaved after the upload.
   * @param highlighter Selection highlight, rebuilt last.
   */
  constructor(
    private readonly painter: SceneMeshPainter,
    private readonly scene: SceneDirtyMarker,
    private readonly highlighter: HighlightInvalidator,
  ) {}

  /**
   * Upload, flag unsaved, rebuild the highlight — in that order.
   *
   * @description
   * The order is semantic, not incidental: bond rebuilds dirty the color
   * buffers, so the highlight has to be rebuilt **after** the upload or a drag
   * renders as a deselect.
   *
   * @returns Nothing.
   */
  flush(): void {
    this.painter.applySceneIndexToMeshes();
    this.scene.markAllUnsaved();
    this.highlighter.invalidateAndRebuild();
  }
}
