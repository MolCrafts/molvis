import type { Mesh } from "@babylonjs/core";
import type { MolecularObject } from "./molecular_object";

/** Which impostor layer of an object a pick landed on. */
export const PICK_TARGET = { atom: 1, bond: 2 } as const;
export type PickTarget = (typeof PICK_TARGET)[keyof typeof PICK_TARGET];

/** One mesh in a picking pass and the number its texels carry. */
export interface PickLayer {
  readonly layer: number;
  readonly object: MolecularObject;
  readonly target: PickTarget;
  readonly mesh: Mesh;
}

/** Layer numbers fit the texel's first byte; 0 means "no hit". */
const MAX_PICK_LAYER = 255;

/**
 * Numbers the impostor layers of every visible object for one picking pass,
 * so a picked texel names its object as well as its render instance.
 */
export class PickLayers {
  private layers: PickLayer[] = [];

  /** Number the atom and bond layers of each visible object, in order. */
  assign(objects: readonly MolecularObject[]): readonly PickLayer[] {
    const layers: PickLayer[] = [];
    const push = (
      object: MolecularObject,
      target: PickTarget,
      mesh: Mesh | undefined,
    ) => {
      if (!mesh) return;
      if (layers.length === MAX_PICK_LAYER) {
        throw new RangeError(
          `Picking supports ${MAX_PICK_LAYER} layers; the scene has more`,
        );
      }
      layers.push({ layer: layers.length + 1, object, target, mesh });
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

  /** The layer a texel names, from the last {@link assign}. */
  resolve(layer: number): PickLayer | undefined {
    return layer >= 1 ? this.layers[layer - 1] : undefined;
  }
}
