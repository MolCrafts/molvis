import { ModifierPipeline } from "../../src/pipeline/pipeline";
import type {
  MolecularObject,
  SceneServices,
} from "../../src/scene/molecular_object";
import { NamedSelections } from "../../src/scene/named_selections";
import type { Trajectory } from "../../src/system/trajectory";

/** As much of an object as a step that reads other frames looks at. */
export function trajectoryObject(
  trajectory: Trajectory | undefined,
  pipeline = new ModifierPipeline(),
  services: object = {},
): MolecularObject {
  return {
    system: { trajectory },
    pipeline,
    selections: new NamedSelections(),
    services: services as SceneServices,
  } as unknown as MolecularObject;
}
