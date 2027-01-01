import type { Mesh, Vector3 } from "@babylonjs/core";
import { toRowIndex } from "@molcrafts/molvis-core";
import { type Block, type Frame, IdGraph } from "@molcrafts/molvis-core/molrs";
import { BondPlaneAxis } from "./artist/bond_plane";
import { uploadInstanceRuns } from "./artist/instance_runs";
import { ATOM_IMPOSTOR_SPEC, BOND_IMPOSTOR_SPEC } from "./artist/material_spec";
import {
  type AtomMeta,
  type BondMeta,
  type BoxMeta,
  type EntityMeta,
  type EntityType,
  MetaRegistry,
} from "./entity_source";
import { makeSelectionKey } from "./selection_manager";

// ============ Registration Options ============

export interface RegisterAtomFrameOptions {
  /**
   * Owning Frame for the registered atom data. MetaRegistry stores this
   * reference and re-derives Block handles on every read so they survive
   * `frame.setMeta` invalidations (see entity_source.ts header).
   */
  frame: Frame;
  mesh: Mesh;
  block: Block;
  buffers: Map<string, Float32Array>;
  /** Render instance → original atom row when unplaced atoms were dropped. */
  instanceMap?: Uint32Array;
}

export interface RegisterBondFrameOptions {
  frame: Frame;
  mesh: Mesh;
  block: Block;
  buffers: Map<string, Float32Array>;
  /** Total bond render instances (may exceed block.nrows() for multi-order bonds). */
  instanceCount?: number;
  /** Optional render-instance → logical bond-id map. */
  instanceMap?: Uint32Array;
}

export interface RegisterBoxOptions {
  mesh: Mesh;
  meta: Omit<BoxMeta, "type">;
}

// ============ Impostor State ============

/**
 * Manages GPU buffers for thin instances in a unified buffer layout:
 * [0..frameOffset) = frame data, [frameOffset..frameOffset+count) = edit data.
 */
/**
 * Logical id → render index for a frame map that names each id at most once
 * (-1 for ids it skips), or undefined when an id repeats (multi-order bonds
 * draw one bond as several instances).
 */
function inverseIfOneToOne(
  map: Uint32Array,
  count: number,
): Int32Array | undefined {
  let largest = -1;
  for (let i = 0; i < count; i++) if (map[i] > largest) largest = map[i];
  const slotOf = new Int32Array(largest + 1).fill(-1);
  for (let i = 0; i < count; i++) {
    if (slotOf[map[i]] !== -1) return undefined;
    slotOf[map[i]] = i;
  }
  return slotOf;
}

export class ImpostorState {
  public count = 0; // Number of EDIT atoms (added on top of frame)
  public capacity: number;
  public frameOffset = 0; // Number of FRAME atoms

  // Per-buffer dirty tracking. `_allDirty` forces a full re-upload (first draw,
  // topology/count change, color change). Otherwise only `_dirtyBuffers` are
  // re-uploaded — the position-only playback path mutates just matrix +
  // instanceData and must NOT re-upload the unchanged color/picking buffers
  // (the per-frame GPU-bandwidth hog for large systems).
  private _allDirty = false;
  private _dirtyBuffers = new Set<string>();
  // True when the frame segment uses identity mapping (no frameInstanceMap):
  // logicalId === render index. In that case frameIdToIndex/logicalToAllIndices
  // are left empty and the accessors synthesize identity on demand — avoiding
  // frameCount Map insertions + frameCount single-element arrays per full draw.
  private _frameMapIdentity = false;
  private _frameInstanceMap: Uint32Array | undefined;
  // Logical id → render index when the frame map is one-to-one (atoms in a
  // spatial or compacted order): -1 where an id has no instance. Replaces the
  // per-id Maps, which at 10^7 atoms would cost gigabytes.
  private _frameSlotOf: Int32Array | undefined;
  public frameIdToIndex = new Map<number, number>();
  /** All render instance indices per logical ID (for multi-order bonds). */
  public logicalToAllIndices = new Map<number, number[]>();

  public buffers = new Map<string, { data: Float32Array; stride: number }>();

  // Mapping for EDIT atoms only: ID -> EditIndex (0..count-1)
  public idToIndex = new Map<number, number>();
  public indexToId = new Map<number, number>();

  constructor(
    public mesh: Mesh,
    bufferDefs: Array<{ name: string; stride: number }>,
    initialCapacity = 64,
  ) {
    this.capacity = initialCapacity;
    for (const def of bufferDefs) {
      this.buffers.set(def.name, {
        data: new Float32Array(this.capacity * def.stride),
        stride: def.stride,
      });
    }
  }

  setFrameData(
    buffers: Map<string, Float32Array>,
    frameCount: number,
    frameInstanceMap?: Uint32Array,
  ): void {
    this.frameOffset = frameCount;
    this._frameInstanceMap = frameInstanceMap?.slice();
    this._frameSlotOf = undefined;
    this.count = 0;
    this.idToIndex.clear();
    this.indexToId.clear();
    this.frameIdToIndex.clear();
    this.logicalToAllIndices.clear();

    // 1. Ensure capacity. Headroom for edits is an eighth of the frame, not
    // a second copy of it: at 10^7 atoms doubling cost gigabytes. Edits past
    // it grow the arrays (and recreate the GPU buffers) as they come.
    if (this.capacity < frameCount) {
      this.capacity = frameCount + Math.max(64, frameCount >>> 3);
      for (const [_, desc] of this.buffers) {
        const newData = new Float32Array(this.capacity * desc.stride);
        desc.data = newData;
      }
    }

    for (const [name, data] of buffers) {
      const desc = this.buffers.get(name);
      if (desc) {
        desc.data.set(
          data.length <= desc.data.length
            ? data
            : data.subarray(0, desc.data.length),
        );
      }
    }

    // Index maps are only needed when render index != logical id, i.e. for
    // multi-order bonds (frameInstanceMap present). Without it the mapping is
    // identity; skip building both maps and let the accessors + getIndex()
    // synthesize identity. This avoids frameCount Map insertions + frameCount
    // single-element arrays on every full draw.
    if (frameInstanceMap) {
      this._frameMapIdentity = false;
      this._frameSlotOf = inverseIfOneToOne(frameInstanceMap, frameCount);
    }
    if (frameInstanceMap && !this._frameSlotOf) {
      for (let i = 0; i < frameCount; i++) {
        const logicalId = frameInstanceMap[i];
        if (!this.frameIdToIndex.has(logicalId)) {
          this.frameIdToIndex.set(logicalId, i);
        }
        // Store ALL render indices per logical ID (multi-order bonds).
        const group = this.logicalToAllIndices.get(logicalId);
        if (group) {
          group.push(i);
        } else {
          this.logicalToAllIndices.set(logicalId, [i]);
        }
      }
    } else if (!frameInstanceMap) {
      this._frameMapIdentity = true;
    }

    this.markAllDirty();
  }

  getStride(name: string): number {
    return this.buffers.get(name)?.stride ?? 4;
  }

  getIdByIndex(bufferIndex: number): number | undefined {
    if (!Number.isInteger(bufferIndex) || bufferIndex < 0) return undefined;
    if (bufferIndex < this.frameOffset) {
      return this._frameInstanceMap?.[bufferIndex] ?? bufferIndex;
    }

    const editIndex = bufferIndex - this.frameOffset;
    if (editIndex < 0 || editIndex >= this.count) return undefined;
    return this.indexToId.get(editIndex);
  }

  getIndex(id: number): number | undefined {
    const editIndex = this.idToIndex.get(id);
    if (editIndex !== undefined) return editIndex + this.frameOffset;
    if (this._frameSlotOf) {
      const slot = Number.isInteger(id) ? this._frameSlotOf[id] : undefined;
      return slot === undefined || slot < 0 ? undefined : slot;
    }
    const frameIndex = this.frameIdToIndex.get(id);
    if (frameIndex !== undefined) return frameIndex;
    if (
      this._frameMapIdentity &&
      Number.isInteger(id) &&
      id >= 0 &&
      id < this.frameOffset
    )
      return id;
    return undefined;
  }

  /**
   * All render-instance indices for a logical id. Multi-instance entities
   * (multi-order bonds) are tracked explicitly in `logicalToAllIndices`;
   * single-instance entities resolve through getIndex() (identity for the
   * frame segment, edit-table for edits), so they need no stored array.
   */
  renderIndicesForLogicalId(id: number): number[] {
    const explicit = this.logicalToAllIndices.get(id);
    if (explicit) return explicit;
    const idx = this.getIndex(id);
    return idx !== undefined ? [idx] : [];
  }

  /** Iterate `[logicalId, firstRenderIndex]` over the frame segment. */
  *frameLogicalIds(): IterableIterator<[number, number]> {
    if (this._frameMapIdentity) {
      for (let i = 0; i < this.frameOffset; i++) yield [i, i];
    } else if (this._frameSlotOf && this._frameInstanceMap) {
      const map = this._frameInstanceMap;
      for (let i = 0; i < this.frameOffset; i++) yield [map[i], i];
    } else {
      yield* this.frameIdToIndex;
    }
  }

  /** Iterate `[logicalId, allRenderIndices]` over the frame segment. */
  *frameLogicalToRenderEntries(): IterableIterator<[number, number[]]> {
    if (this._frameMapIdentity) {
      for (let i = 0; i < this.frameOffset; i++) yield [i, [i]];
    } else if (this._frameSlotOf && this._frameInstanceMap) {
      const map = this._frameInstanceMap;
      for (let i = 0; i < this.frameOffset; i++) yield [map[i], [i]];
    } else {
      yield* this.logicalToAllIndices;
    }
  }

  /**
   * Every logical id currently on canvas: frame segment, then edit segment.
   * This is the WYSIWYG universe for select-all — meta-registry ids that are
   * not rendered must never enter the selection.
   */
  *allLogicalIds(): IterableIterator<number> {
    for (const [id] of this.frameLogicalIds()) {
      yield id;
    }
    yield* this.idToIndex.keys();
  }

  /**
   * Append one logical entity occupying `subCount` contiguous render slots.
   * Caller-provided `values` must be sized `stride * subCount` per buffer.
   * For subCount > 1 the entity is registered in `logicalToAllIndices` so
   * picking, removal, and selection treat the N slots as one logical id —
   * mirroring how frame-mode multi-order bonds are laid out.
   */
  append(
    id: number,
    values: Map<string, Float32Array | number[]>,
    subCount = 1,
    upload?: () => void,
  ): number {
    if (this.idToIndex.has(id)) throw new Error(`Duplicate ID ${id}`);
    while (this.frameOffset + this.count + subCount > this.capacity) {
      this.grow();
    }

    const firstEditIndex = this.count;
    const firstAbsIndex = this.frameOffset + firstEditIndex;

    for (const [name, desc] of this.buffers) {
      const vals = values.get(name);
      if (vals) {
        const arr =
          vals instanceof Float32Array ? vals : new Float32Array(vals);
        desc.data.set(arr, firstAbsIndex * desc.stride);
      }
    }

    this.resizeAndUpload(subCount, upload);
    for (let s = 0; s < subCount; s++) {
      this.indexToId.set(firstEditIndex + s, id);
    }
    this.idToIndex.set(id, firstEditIndex);

    if (subCount > 1) {
      const all: number[] = [];
      for (let s = 0; s < subCount; s++) all.push(firstAbsIndex + s);
      this.logicalToAllIndices.set(id, all);
    }

    return firstAbsIndex;
  }

  // Upload the candidate buffers before committing the ID maps, metadata
  // and topology. A late upload failure may have replaced some GPU buffers.
  private resizeAndUpload(
    delta: number,
    upload?: () => void,
    restore?: Array<() => void>,
  ): void {
    this.count += delta;
    this.markAllDirty();
    if (!upload) return;
    try {
      upload();
    } catch (error) {
      this.count -= delta;
      for (const revert of restore ?? []) revert();
      this.markAllDirty();
      try {
        upload();
      } catch (recovery) {
        throw new AggregateError(
          [error, recovery],
          "Mesh upload and recovery failed",
        );
      }
      throw error;
    }
  }

  /**
   * Number of contiguous render slots an edit-space id occupies.
   * 1 for single-order bonds / atoms; N for multi-order bonds.
   */
  private editSubCount(id: number): number {
    const all = this.logicalToAllIndices.get(id);
    return all ? all.length : 1;
  }

  read(id: number, bufferName: string): Float32Array | null {
    const absIndex = this.getIndex(id);
    if (absIndex === undefined) return null;

    const desc = this.buffers.get(bufferName);
    if (!desc) return null;

    if (absIndex * desc.stride >= desc.data.length) return null;

    const start = absIndex * desc.stride;
    return desc.data.subarray(start, start + desc.stride);
  }

  /**
   * Like `read` but returns all N contiguous slots belonging to this
   * logical id (1 for single-instance entities, >1 for multi-order bonds).
   * Used by DeleteBondCommand to snapshot every sub-instance before removal.
   */
  readAll(id: number, bufferName: string): Float32Array | null {
    const firstAbs = this.getIndex(id);
    if (firstAbs === undefined) return null;
    const subCount = this.logicalToAllIndices.get(id)?.length ?? 1;

    const desc = this.buffers.get(bufferName);
    if (!desc) return null;
    const start = firstAbs * desc.stride;
    const end = start + subCount * desc.stride;
    if (end > desc.data.length) return null;
    return desc.data.subarray(start, end);
  }

  /**
   * Remove a logical id, freeing all its contiguous render slots.
   * For single-slot ids this degenerates to the old swap-with-last behavior
   * via the same shift-down pass; for multi-slot ids (order > 1 bonds) the
   * whole block is evicted and tail entries shift to fill the gap.
   */
  remove(id: number, upload?: () => void): void {
    const firstEditIndex = this.idToIndex.get(id);
    if (firstEditIndex === undefined) return;

    const subCount = this.editSubCount(id);
    const firstAbsIndex = this.frameOffset + firstEditIndex;
    const tailSrcAbs = firstAbsIndex + subCount;
    const totalAbs = this.frameOffset + this.count;
    const tailRenderSlots = totalAbs - tailSrcAbs;

    const restore: Array<() => void> = [];
    if (tailRenderSlots > 0) {
      for (const desc of this.buffers.values()) {
        const dstStart = firstAbsIndex * desc.stride;
        const srcStart = tailSrcAbs * desc.stride;
        const byteLen = tailRenderSlots * desc.stride;
        if (upload) {
          // Only the removed slots are lost. The shifted tail can slide back.
          const removed = desc.data.slice(dstStart, srcStart);
          restore.push(() => {
            desc.data.copyWithin(srcStart, dstStart, dstStart + byteLen);
            desc.data.set(removed, dstStart);
          });
        }
        desc.data.copyWithin(dstStart, srcStart, srcStart + byteLen);
      }
    }
    this.resizeAndUpload(-subCount, upload, restore);

    this.idToIndex.delete(id);
    this.logicalToAllIndices.delete(id);
    for (let s = 0; s < subCount; s++) {
      this.indexToId.delete(firstEditIndex + s);
    }

    // Shift every displaced id/block down by subCount.
    const affectedIds: number[] = [];
    for (const [otherId, otherEditIdx] of this.idToIndex) {
      if (otherEditIdx > firstEditIndex) affectedIds.push(otherId);
    }
    // Process in ascending order so indexToId cleanup never clobbers a slot
    // that still belongs to an unshifted entry.
    affectedIds.sort(
      (a, b) => (this.idToIndex.get(a) ?? 0) - (this.idToIndex.get(b) ?? 0),
    );
    for (const otherId of affectedIds) {
      const oldEditIdx = this.idToIndex.get(otherId);
      if (oldEditIdx === undefined) continue;
      const newEditIdx = oldEditIdx - subCount;
      const otherSubCount = this.editSubCount(otherId);

      for (let s = 0; s < otherSubCount; s++) {
        this.indexToId.delete(oldEditIdx + s);
      }
      this.idToIndex.set(otherId, newEditIdx);
      for (let s = 0; s < otherSubCount; s++) {
        this.indexToId.set(newEditIdx + s, otherId);
      }

      const oldAbs = this.logicalToAllIndices.get(otherId);
      if (oldAbs) {
        this.logicalToAllIndices.set(
          otherId,
          oldAbs.map((a) => a - subCount),
        );
      }
    }
  }

  updateMulti(id: number, values: Map<string, Float32Array | number[]>): void {
    const absIndex = this.getIndex(id);
    if (absIndex === undefined) return;

    for (const [name, vals] of values) {
      const desc = this.buffers.get(name);
      if (!desc) continue;
      const arr = vals instanceof Float32Array ? vals : new Float32Array(vals);
      desc.data.set(arr, absIndex * desc.stride);
    }
    this.markAllDirty();
  }

  getTotalCount(): number {
    return this.frameOffset + this.count;
  }

  /** True when any buffer needs re-upload. */
  get needsUpload(): boolean {
    return this._allDirty || this._dirtyBuffers.size > 0;
  }

  /** Mark every buffer dirty — a full re-upload (structural/color change). */
  markAllDirty(): void {
    this._allDirty = true;
  }

  /**
   * Mark specific buffers dirty for a partial re-upload. Used by the
   * position-only playback fast path so unchanged color/picking buffers are
   * not re-sent to the GPU. A pending full re-upload (`_allDirty`) wins.
   */
  markDirty(...names: string[]): void {
    if (this._allDirty) return;
    for (const name of names) this._dirtyBuffers.add(name);
  }

  /** True when a full re-upload (all buffers) is pending. */
  get isAllDirty(): boolean {
    return this._allDirty;
  }

  /** Whether `name` must be re-uploaded this cycle. */
  isBufferDirty(name: string): boolean {
    return this._allDirty || this._dirtyBuffers.has(name);
  }

  markUploaded(): void {
    this._allDirty = false;
    this._dirtyBuffers.clear();
  }

  /**
   * Upload the drawn instances of a named buffer. The GPU buffer persists at
   * this state's capacity and is updated in place; it is recreated only
   * after the CPU array grew (a new array the mesh does not hold yet).
   */
  uploadBuffer(name: string): void {
    const desc = this.buffers.get(name);
    if (!desc) return;
    const total = this.frameOffset + this.count;
    uploadInstanceRuns(this.mesh, name, desc.data, desc.stride, [[0, total]]);
  }

  private grow(): void {
    const newCapacity = this.capacity * 2;
    for (const [, desc] of this.buffers) {
      const newData = new Float32Array(newCapacity * desc.stride);
      newData.set(desc.data);
      desc.data = newData;
    }
    this.capacity = newCapacity;
  }

  /**
   * Promote the frame segment [0..frameOffset) into edit space.
   * After promotion, frameOffset becomes 0 and all existing instances are editable.
   *
   * Uses frameIdToIndex/logicalToAllIndices to promote only actual logical IDs,
   * avoiding phantom entries for multi-order bond render instances.
   */
  promoteFrameSegmentToEdits(): void {
    if (this.frameOffset === 0) return;

    const oldFrameOffset = this.frameOffset;
    const oldEditCount = this.count;

    const newIdToIndex = new Map<number, number>();
    const newIndexToId = new Map<number, number>();

    // Promote using logical-ID-to-render-index mapping.
    // For multi-order bonds, frameIdToIndex contains only actual logical IDs
    // (not the extra render instances), preventing phantom edit entries.
    // Use the identity-aware accessors so promotion works whether or not the
    // frame-segment maps were materialized (identity mapping skips them).
    for (const [logicalId, firstRenderIndex] of this.frameLogicalIds()) {
      newIdToIndex.set(logicalId, firstRenderIndex);
    }
    // Map ALL render indices back to their logical IDs (needed for picking)
    for (const [
      logicalId,
      renderIndices,
    ] of this.frameLogicalToRenderEntries()) {
      for (const renderIndex of renderIndices) {
        newIndexToId.set(renderIndex, logicalId);
      }
    }

    for (const [id, editIndex] of this.idToIndex) {
      const promotedIndex = oldFrameOffset + editIndex;
      newIdToIndex.set(id, promotedIndex);
    }
    for (const [editIndex, id] of this.indexToId) {
      newIndexToId.set(oldFrameOffset + editIndex, id);
    }

    this.frameIdToIndex.clear();
    this._frameInstanceMap = undefined;
    this._frameSlotOf = undefined;
    this._frameMapIdentity = false;
    this.frameOffset = 0;
    this.count = oldFrameOffset + oldEditCount;
    this.idToIndex = newIdToIndex;
    this.indexToId = newIndexToId;
  }
}

export class MeshRegistry {
  private atoms: ImpostorState | null = null;
  private bonds: ImpostorState | null = null;

  registerAtomLayer(mesh: Mesh): void {
    if (this.atoms && this.atoms.mesh === mesh) return;
    this.atoms = new ImpostorState(mesh, ATOM_IMPOSTOR_SPEC.bufferDefs);
  }

  registerBondLayer(mesh: Mesh): void {
    if (this.bonds && this.bonds.mesh === mesh) return;
    this.bonds = new ImpostorState(mesh, BOND_IMPOSTOR_SPEC.bufferDefs);
  }

  registerBox(_mesh: Mesh): void {
    // storage only
  }

  getAtomState(): ImpostorState | null {
    return this.atoms;
  }
  getBondState(): ImpostorState | null {
    return this.bonds;
  }

  getPoolForMesh(meshId: number): ImpostorState | null {
    if (this.atoms && this.atoms.mesh.uniqueId === meshId) return this.atoms;
    if (this.bonds && this.bonds.mesh.uniqueId === meshId) return this.bonds;
    return null;
  }

  allocateAtom(
    id: number,
    data: Map<string, Float32Array | number[]>,
    upload?: () => void,
  ): number {
    if (!this.atoms) throw new Error("No atom layer registered");
    return this.atoms.append(id, data, 1, upload);
  }

  allocateBond(
    id: number,
    data: Map<string, Float32Array | number[]>,
    subCount = 1,
    upload?: () => void,
  ): number {
    if (!this.bonds) throw new Error("No bond layer registered");
    return this.bonds.append(id, data, subCount, upload);
  }

  updateAtom(id: number, data: Map<string, Float32Array | number[]>): void {
    if (this.atoms) this.atoms.updateMulti(id, data);
  }

  updateBond(id: number, data: Map<string, Float32Array | number[]>): void {
    if (this.bonds) this.bonds.updateMulti(id, data);
  }

  freeAtom(id: number, upload?: () => void): void {
    if (this.atoms) this.atoms.remove(id, upload);
  }

  freeBond(id: number, upload?: () => void): void {
    if (this.bonds) this.bonds.remove(id, upload);
  }

  clear(): void {
    this.atoms = null;
    this.bonds = null;
  }
}

// ============ SceneIndex ============

/**
 * SceneIndex: unified registry for entity metadata, GPU buffers, and topology.
 */
export class SceneIndex {
  public readonly meshRegistry = new MeshRegistry();
  public readonly metaRegistry = new MetaRegistry();
  /** Bond graph of the live scene by atom and bond id (molrs `IdGraph`). */
  public topology: IdGraph = new IdGraph();

  private allUnsaved = false;
  public onDirtyChange?: (isDirty: boolean) => void;

  private readonly planeAxis = new BondPlaneAxis();

  // ============ Query APIs ============

  /**
   * Atoms on the canvas: the rendered frame's plus the edit working tree's
   * (`scene.draw_frame` stamps, Edit-mode drawing). Zero when nothing is drawn.
   */
  get atomCount(): number {
    return this.meshRegistry.getAtomState()?.getTotalCount() ?? 0;
  }

  /**
   * Write into `out` the axis a multiple bond's strokes are offset along,
   * resolved from the live topology graph.
   *
   * Same {@link BondPlaneAxis} the frame draw runs — an edit-pool bond lands in
   * the plane its neighbors define, not one the camera happened to suggest, so
   * dragging an atom of a benzene ring keeps its double bonds flat in the ring.
   * Endpoint positions are passed in rather than read back from meta because a
   * drag resolves the axis before the dragged atom's meta is updated.
   */
  bondPlaneAxis(
    atomId1: number,
    position1: Vector3,
    atomId2: number,
    position2: Vector3,
    direction: Vector3,
    out: Vector3,
  ): void {
    this.planeAxis.reset(direction);
    this.offerBondNeighbors(atomId1, position1, atomId2);
    this.offerBondNeighbors(atomId2, position2, atomId1);
    this.planeAxis.resolve(out);
  }

  private offerBondNeighbors(
    anchor: number,
    anchorPosition: Vector3,
    partner: number,
  ): void {
    for (const neighbor of this.topology.neighbors(anchor)) {
      if (neighbor === partner || neighbor === anchor) continue;
      const meta = this.metaRegistry.atoms.getMeta(neighbor);
      if (!meta) continue;
      this.planeAxis.offer(
        meta.position.x - anchorPosition.x,
        meta.position.y - anchorPosition.y,
        meta.position.z - anchorPosition.z,
      );
    }
  }

  getType(meshId: number): EntityType | null {
    const atomMesh = this.meshRegistry.getAtomState()?.mesh;
    if (atomMesh && atomMesh.uniqueId === meshId) return "atom";

    const bondMesh = this.meshRegistry.getBondState()?.mesh;
    if (bondMesh && bondMesh.uniqueId === meshId) return "bond";

    return null;
  }

  getMeta(meshId: number, subIndex?: number): EntityMeta | null {
    const atomState = this.meshRegistry.getAtomState();
    if (atomState && atomState.mesh.uniqueId === meshId) {
      if (subIndex === undefined) return null;
      const id = atomState.getIdByIndex(subIndex);
      return id === undefined ? null : this.metaRegistry.atoms.getMeta(id);
    }

    const bondState = this.meshRegistry.getBondState();
    if (bondState && bondState.mesh.uniqueId === meshId) {
      if (subIndex === undefined) return null;
      const id = bondState.getIdByIndex(subIndex);
      return id === undefined ? null : this.metaRegistry.bonds.getMeta(id);
    }

    return null;
  }

  /**
   * Get the selection key (MeshID:SubIndex) for a logical Atom ID.
   * This performs a reverse lookup.
   */
  getSelectionKeyForAtom(atomId: number): string | null {
    const atomState = this.meshRegistry.getAtomState();
    if (!atomState) return null;

    const index = atomState.getIndex(atomId);
    return index === undefined
      ? null
      : makeSelectionKey(atomState.mesh.uniqueId, index);
  }

  /**
   * Get the selection key (MeshID:SubIndex) for a logical Bond ID.
   * For multi-order bonds this returns the first render instance.
   */
  getSelectionKeyForBond(bondId: number): string | null {
    const bondState = this.meshRegistry.getBondState();
    if (!bondState) return null;

    const absIndex = bondState.getIndex(bondId);
    if (absIndex === undefined) return null;
    return makeSelectionKey(bondState.mesh.uniqueId, absIndex);
  }

  /**
   * Get ALL selection keys for a logical Bond ID.
   * For multi-order bonds returns one key per render instance (e.g. 2 for double bond).
   */
  getSelectionKeysForBond(bondId: number): string[] {
    const bondState = this.meshRegistry.getBondState();
    if (!bondState) return [];

    const indices = bondState.renderIndicesForLogicalId(bondId);
    if (indices.length === 0) return [];

    return indices.map((idx) => makeSelectionKey(bondState.mesh.uniqueId, idx));
  }

  getNextAtomId(): number {
    return this.metaRegistry.atoms.getMaxId() + 1;
  }

  getNextBondId(): number {
    return this.metaRegistry.bonds.getMaxId() + 1;
  }

  // ============ Registration APIs ============

  /**
   * Register the atom layer for a frame: mesh, GPU buffers, meta source,
   * topology atoms.
   *
   * Does **not** reset the topology: a layer does not know whether it runs
   * first or last in the pass. Draw order follows the pipeline (Bonds
   * auto-attaches ahead of Particles), so resetting here wiped the edges the
   * bond layer had just registered, leaving `topology.incident` empty for every
   * atom. The pass owns that lifetime — see `MolvisApp.applyPipeline`, which
   * clears once per full rebuild before any Draw runs.
   *
   * Stores the owning Frame in MetaRegistry (not borrowed Block handles,
   * which go stale on frame.setMeta).
   */
  registerAtomFrame(options: RegisterAtomFrameOptions): void {
    const { frame, mesh, block, buffers, instanceMap } = options;

    this.meshRegistry.registerAtomLayer(mesh);
    const matrixLen = buffers.get("matrix")?.length;
    const instanceCount =
      instanceMap?.length ??
      (matrixLen !== undefined ? matrixLen / 16 : block.nRows);
    this.meshRegistry
      .getAtomState()
      ?.setFrameData(buffers, instanceCount, instanceMap);
    this.metaRegistry.atoms.setFrame(frame);

    this.topology.addAtoms(
      instanceMap ?? Uint32Array.from({ length: block.nRows }, (_, i) => i),
    );
  }

  /**
   * Register the bond layer: mesh, GPU buffers, meta source, and
   * append bond entries to the existing topology (without clearing
   * it, so atoms registered by {@link registerAtomFrame} are kept).
   */
  registerBondFrame(options: RegisterBondFrameOptions): void {
    const { frame, mesh, block, buffers, instanceCount, instanceMap } = options;

    this.meshRegistry.registerBondLayer(mesh);
    const renderCount = instanceCount ?? block.nRows;
    this.meshRegistry
      .getBondState()
      ?.setFrameData(buffers, renderCount, instanceMap);
    this.metaRegistry.bonds.setFrame(frame);

    const iAtoms = block.view("atomi") as BigUint64Array;
    const jAtoms = block.view("atomj") as BigUint64Array;
    if (!iAtoms || !jAtoms) return;
    // Copy out of the zero-copy views before the WASM call allocates.
    const i = Uint32Array.from(iAtoms, toRowIndex);
    const j = Uint32Array.from(jAtoms, toRowIndex);
    this.topology.addBonds(
      Uint32Array.from({ length: block.nRows }, (_, b) => b),
      i,
      j,
    );
  }

  registerBox(options: RegisterBoxOptions): void {
    this.meshRegistry.registerBox(options.mesh);
    this.metaRegistry.box = { type: "box", ...options.meta };
  }

  registerBoxFromFrame(mesh: Mesh, meta: Omit<BoxMeta, "type">): void {
    this.meshRegistry.registerBox(mesh);
    this.metaRegistry.box = { type: "box", ...meta };
  }

  /** Drop the box meta (mesh disposal is the caller's job).
   *  Scoped to box only — does NOT touch atom/bond layers. */
  unregisterBox(): void {
    this.metaRegistry.box = null;
  }

  // ============ Creation / Editing APIs ============

  createAtom(
    meta: Omit<AtomMeta, "type">,
    buffers: Map<string, Float32Array | number[]>,
    upload?: () => void,
  ): void {
    this.meshRegistry.allocateAtom(meta.atomId, buffers, upload);
    this.metaRegistry.atoms.setEdit(meta.atomId, { type: "atom", ...meta });
    this.topology.addAtom(meta.atomId);
    this.markAllUnsaved();
  }

  createBond(
    meta: Omit<BondMeta, "type">,
    buffers: Map<string, Float32Array | number[]>,
    subCount = 1,
    upload?: () => void,
  ): void {
    this.meshRegistry.allocateBond(meta.bondId, buffers, subCount, upload);
    this.metaRegistry.bonds.setEdit(meta.bondId, { type: "bond", ...meta });
    this.topology.addBond(meta.bondId, meta.atomId1, meta.atomId2);
    this.markAllUnsaved();
  }

  unregisterEditAtom(
    _baseMeshId: number,
    atomId: number,
    upload?: () => void,
  ): void {
    // Ignore baseMeshId (we have global source)
    this.meshRegistry.freeAtom(atomId, upload);
    this.metaRegistry.atoms.removeEdit(atomId);
    this.topology.removeAtom(atomId);
    this.markAllUnsaved();
  }

  unregisterEditBond(
    _baseMeshId: number,
    bondId: number,
    upload?: () => void,
  ): void {
    this.meshRegistry.freeBond(bondId, upload);
    this.metaRegistry.bonds.removeEdit(bondId);
    this.topology.removeBond(bondId);
    this.markAllUnsaved();
  }

  updateAtom(
    _baseMeshId: number,
    atomId: number,
    meta: Partial<Omit<AtomMeta, "type">>,
    bufferUpdates?: Map<string, Float32Array>,
  ): void {
    const existing = this.metaRegistry.atoms.getMeta(atomId);
    if (existing) {
      const updated = { ...existing, ...meta };
      this.metaRegistry.atoms.setEdit(atomId, updated);
    }

    if (bufferUpdates) {
      this.meshRegistry.updateAtom(atomId, bufferUpdates);
    }
    this.markAllUnsaved();
  }

  updateBond(
    _baseMeshId: number,
    bondId: number,
    meta: Partial<Omit<BondMeta, "type">>,
    bufferUpdates?: Map<string, Float32Array>,
  ): void {
    const existing = this.metaRegistry.bonds.getMeta(bondId);
    if (existing) {
      const updated = { ...existing, ...meta };
      this.metaRegistry.bonds.setEdit(bondId, updated);
    }

    if (bufferUpdates) {
      this.meshRegistry.updateBond(bondId, bufferUpdates);
    }
    this.markAllUnsaved();
  }

  unregister(_meshId: number): void {
    this.clear();
  }

  markAllUnsaved() {
    if (this.allUnsaved) return;
    this.allUnsaved = true;
    this.onDirtyChange?.(true);
  }

  get hasUnsavedChanges() {
    return this.allUnsaved;
  }

  markAllSaved() {
    if (!this.allUnsaved) return;
    this.allUnsaved = false;
    this.onDirtyChange?.(false);
  }

  /**
   * Convert currently loaded frame entities into editable pool entries.
   * This is used when entering Edit mode so frame atoms/bonds are editable in place.
   */
  promoteFrameToEditPool(): void {
    // Render-side only. Meta stays copy-on-write: `MetaSource.getMeta` already
    // falls back to the frame block, `getAllIds` already enumerates it, and an
    // edit (move, retype, delete) writes its own entry or tombstone. Copying
    // every frame entity into the edit map up front — which is what nulling
    // the frame source used to force — cost 35.6 s of the 33-36 s freeze on a
    // 500 000-atom system, against 81 ms for the index maps below.
    this.meshRegistry.getAtomState()?.promoteFrameSegmentToEdits();
    this.meshRegistry.getBondState()?.promoteFrameSegmentToEdits();
  }

  clear(): void {
    this.meshRegistry.clear();
    this.metaRegistry.clear();
    this.topology.clear();
    this.markAllSaved();
  }

  /**
   * Compute the bounding box of the entire scene (atoms).
   */
  getBounds(): {
    min: { x: number; y: number; z: number };
    max: { x: number; y: number; z: number };
  } | null {
    const atomState = this.meshRegistry.getAtomState();
    if (!atomState) return null;

    const buffer = atomState.buffers.get("instanceData");
    if (!buffer) return null;

    const data = buffer.data;
    const totalCount = atomState.frameOffset + atomState.count;
    if (totalCount === 0) return null;

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;

    // instanceData stride is 4: [x, y, z, r]. Expand each atom's box by its
    // radius so an edge atom's whole van-der-Waals sphere is enclosed (the
    // radius `r` used to be read and discarded here).
    const stride = 4;

    for (let i = 0; i < totalCount; i++) {
      const idx = i * stride;
      const x = data[idx];
      const y = data[idx + 1];
      const z = data[idx + 2];
      const r = data[idx + 3];

      if (x - r < minX) minX = x - r;
      if (y - r < minY) minY = y - r;
      if (z - r < minZ) minZ = z - r;

      if (x + r > maxX) maxX = x + r;
      if (y + r > maxY) maxY = y + r;
      if (z + r > maxZ) maxZ = z + r;
    }

    if (minX === Number.POSITIVE_INFINITY) return null;

    return {
      min: { x: minX, y: minY, z: minZ },
      max: { x: maxX, y: maxY, z: maxZ },
    };
  }

  /**
   * Raw atom centers and radii for oriented-bounding-box / PCA framing.
   *
   * Returns owned copies (not WASM/GPU-memory views) read from the same
   * `instanceData` buffer `getBounds` scans (stride 4: `[x, y, z, r]`):
   * `points` is a flat `[x,y,z, …]` array and `radii` the matching per-atom
   * radii, both length `count`. Returns `null` when there is no atom state.
   */
  getBoundsData(): { points: Float64Array; radii: Float64Array } | null {
    const atomState = this.meshRegistry.getAtomState();
    if (!atomState) return null;

    const buffer = atomState.buffers.get("instanceData");
    if (!buffer) return null;

    const data = buffer.data;
    const totalCount = atomState.frameOffset + atomState.count;
    if (totalCount === 0) return null;

    const stride = 4;
    const points = new Float64Array(totalCount * 3);
    const radii = new Float64Array(totalCount);
    for (let i = 0; i < totalCount; i++) {
      const idx = i * stride;
      points[i * 3] = data[idx];
      points[i * 3 + 1] = data[idx + 1];
      points[i * 3 + 2] = data[idx + 2];
      radii[i] = data[idx + 3];
    }
    return { points, radii };
  }

  // ============ Attribute APIs ============

  /**
   * Set an attribute for an atom.
   * Updates the staging layer (MetaRegistry).
   */
  setAttribute(type: "atom" | "bond", id: number, key: string, value: unknown) {
    if (type === "atom") {
      this.metaRegistry.atoms.setAttribute(id, key, value);
    } else if (type === "bond") {
      this.metaRegistry.bonds.setAttribute(id, key, value);
    }
    this.markAllUnsaved();
  }

  /**
   * Get an attribute value.
   */
  getAttribute(type: "atom" | "bond", id: number, key: string): unknown {
    if (type === "atom") {
      return this.metaRegistry.atoms.getAttribute(id, key);
    }
    if (type === "bond") {
      return this.metaRegistry.bonds.getAttribute(id, key);
    }
    return undefined;
  }
}
