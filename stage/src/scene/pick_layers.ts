import type { Mesh } from "@babylonjs/core";
import type { MolecularObject } from "./molecular_object";

/** Which impostor layer of an object a pick landed on. */
export const PICK_TARGET = { atom: 1, bond: 2 } as const;
export type PickTarget = (typeof PICK_TARGET)[keyof typeof PICK_TARGET];

/**
 * One mesh in a picking pass and its id range: its instance `i` is drawn as
 * pick id `base + i + 1` (0 is the cleared background).
 */
export interface PickLayer {
  readonly base: number;
  readonly count: number;
  readonly object: MolecularObject;
  readonly target: PickTarget;
  readonly mesh: Mesh;
}

/** A pick id resolved to its layer and the render instance inside it. */
export interface PickedInstance {
  readonly layer: PickLayer;
  readonly instance: number;
}

/** Ids fill one 32-bit texel; 0 means "no hit". */
const MAX_PICK_INSTANCES = 2 ** 32 - 1;

/**
 * Gives the impostor layers of every visible object disjoint, contiguous id
 * ranges for one picking pass, so a picked texel names its object, its layer
 * and its render instance at once.
 */
export class PickLayers {
  private layers: PickLayer[] = [];

  /** Assign id ranges to the atom and bond layers of each visible object. */
  assign(objects: readonly MolecularObject[]): readonly PickLayer[] {
    const layers: PickLayer[] = [];
    let next = 0;
    const push = (
      object: MolecularObject,
      target: PickTarget,
      mesh: Mesh | undefined,
    ) => {
      if (!mesh) return;
      const count = mesh.forcedInstanceCount;
      if (next + count > MAX_PICK_INSTANCES) {
        throw new RangeError(
          `Picking supports ${MAX_PICK_INSTANCES} instances; the scene has more`,
        );
      }
      layers.push({ base: next, count, object, target, mesh });
      next += count;
    };
    for (const object of objects) {
      if (!object.visible) continue;
      const registry = object.sceneIndex.meshRegistry;
      push(object, PICK_TARGET.atom, registry.getAtomState()?.mesh);
      push(object, PICK_TARGET.bond, registry.getBondState()?.mesh);
    }
    this.layers = layers;
    return layers;
  }

  /** The layer and instance a pick id names, from the last {@link assign}. */
  resolve(id: number): PickedInstance | undefined {
    const index = id - 1;
    let lo = 0;
    let hi = this.layers.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const layer = this.layers[mid];
      if (index < layer.base) hi = mid - 1;
      else if (index >= layer.base + layer.count) lo = mid + 1;
      else return { layer, instance: index - layer.base };
    }
    return undefined;
  }
}
