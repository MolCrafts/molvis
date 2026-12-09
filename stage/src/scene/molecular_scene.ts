import { EventEmitter } from "@molcrafts/molvis-core/events";
import type { DataSource } from "../pipeline/data_source";
import { PipelineCancelledError } from "../pipeline/run_steps";
import { MolecularObject, type SceneServices } from "./molecular_object";

/** One atom of one object: the scene-wide identity of an atom. */
export interface AtomRef {
  readonly objectId: string;
  readonly atomId: number;
}

/** What {@link MolecularScene} emits as objects come and go. */
export interface MolecularSceneEvents {
  "object-added": { object: MolecularObject };
  "object-removed": { id: string };
}

/**
 * The objects drawn into one canvas, in insertion order. Each object owns
 * its sources, pipeline branch, layers and transform; the scene owns their
 * lifetime and hands every new object the shared services.
 */

export class MolecularScene extends EventEmitter<MolecularSceneEvents> {
  private readonly byId = new Map<string, MolecularObject>();
  private nextSerial = 1;

  constructor(readonly services: SceneServices) {
    super();
  }

  get objects(): readonly MolecularObject[] {
    return [...this.byId.values()];
  }

  get(id: string): MolecularObject | undefined {
    return this.byId.get(id);
  }

  /** A new, empty object. */
  create(name: string): MolecularObject {
    let id = `object-${this.nextSerial++}`;
    while (this.byId.has(id)) id = `object-${this.nextSerial++}`;
    return this.adopt(new MolecularObject(id, name, this.services));
  }

  /** Take ownership of an object built elsewhere (the app's primary). */
  adopt(object: MolecularObject): MolecularObject {
    if (this.byId.has(object.id)) {
      throw new Error(`Object ${object.id} is already in the scene`);
    }
    this.byId.set(object.id, object);
    this.emit("object-added", { object });
    return object;
  }

  /** A new object holding `source`, drawn once. */
  async load(name: string, source: DataSource): Promise<MolecularObject> {
    const object = this.create(name);
    await object.addSource(source);
    try {
      await object.render();
    } catch (error) {
      // A render started meanwhile superseded this one and presents.
      if (!(error instanceof PipelineCancelledError)) throw error;
    }
    return object;
  }

  /** Selected atoms of every object, by object then ascending atom id. */
  selectedAtoms(): AtomRef[] {
    const refs: AtomRef[] = [];
    for (const object of this.byId.values()) {
      const ids = [...object.selection.getSelectedAtomIds()].sort(
        (a, b) => a - b,
      );
      for (const atomId of ids) refs.push({ objectId: object.id, atomId });
    }
    return refs;
  }

  /**
   * Replace the selection with `refs`: each object selects exactly its own
   * atoms and every other object clears. Throws on an unknown object.
   */
  select(refs: Iterable<AtomRef>): void {
    const byObject = new Map<MolecularObject, number[]>();
    for (const { objectId, atomId } of refs) {
      const object = this.byId.get(objectId);
      if (!object) throw new Error(`No object ${objectId} in the scene`);
      const ids = byObject.get(object) ?? [];
      ids.push(atomId);
      byObject.set(object, ids);
    }
    for (const object of this.byId.values()) {
      const atoms = byObject.get(object);
      if (atoms) object.selection.apply({ type: "replace", atoms });
      else object.selection.apply({ type: "clear" });
    }
  }

  /**
   * Identities of `of`'s drawn atoms within `cutoff` Å of any drawn atom of
   * `around`, in world space (each object's own transform applied), in
   * ascending order. The two may be one object.
   */
  atomsNear(
    of: MolecularObject,
    around: MolecularObject,
    cutoff: number,
  ): number[] {
    if (!(cutoff >= 0)) {
      throw new Error(
        `atomsNear: cutoff must be a non-negative number, got ${cutoff}`,
      );
    }
    const target = of.worldAtoms();
    const probe = around.worldAtoms().positions;
    const cutoffSq = cutoff * cutoff;
    const near: number[] = [];
    for (let i = 0; i < target.identities.length; i++) {
      const x = target.positions[3 * i];
      const y = target.positions[3 * i + 1];
      const z = target.positions[3 * i + 2];
      for (let j = 0; j < probe.length; j += 3) {
        const dx = probe[j] - x;
        const dy = probe[j + 1] - y;
        const dz = probe[j + 2] - z;
        if (dx * dx + dy * dy + dz * dz <= cutoffSq) {
          near.push(target.identities[i]);
          break;
        }
      }
    }
    return near.sort((a, b) => a - b);
  }

  /** Dispose an object's layers and drop it. `false` if it is not here. */
  remove(id: string): boolean {
    const object = this.byId.get(id);
    if (!object) return false;
    this.byId.delete(id);
    object.dispose();
    this.emit("object-removed", { id });
    return true;
  }
}
