import type { DataSource } from "../pipeline/data_source";
import { MolecularObject, type SceneServices } from "./molecular_object";

/**
 * The objects drawn into one canvas, in insertion order. Each object owns
 * its sources, pipeline branch, layers and transform; the scene owns their
 * lifetime and hands every new object the shared services.
 */
export class MolecularScene {
  private readonly byId = new Map<string, MolecularObject>();
  private nextSerial = 1;

  constructor(readonly services: SceneServices) {}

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
    return object;
  }

  /** A new object holding `source`, drawn once. */
  async load(name: string, source: DataSource): Promise<MolecularObject> {
    const object = this.create(name);
    await object.addSource(source);
    await object.render();
    return object;
  }

  /** Dispose an object's layers and drop it. `false` if it is not here. */
  remove(id: string): boolean {
    const object = this.byId.get(id);
    if (!object) return false;
    this.byId.delete(id);
    object.dispose();
    return true;
  }
}
