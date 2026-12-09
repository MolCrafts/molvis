import { Vector3 } from "@babylonjs/core";
import type { Box } from "@molcrafts/molvis-core/molrs";
import type { MolvisApp } from "../../app";
import {
  measureAngle,
  measureDihedral,
  measureDisplacement,
} from "../../coords/measure";
import { ParamError, type ParamSpec } from "../../pipeline/param_schema";
import type { CommandSpec } from "../registry";

const RAD_TO_DEG = 180 / Math.PI;

function atomIds(description: string): ParamSpec {
  return {
    kind: "list",
    label: "Atoms",
    description,
    default: [],
    required: true,
    item: {
      kind: "number",
      label: "Atom id",
      default: 0,
      integer: true,
      min: 0,
    },
  };
}

/**
 * Exactly `count` distinct scene atoms as positions, in the order given.
 * Each is the atom's displayed center — the impostor `instanceData` the
 * shader draws, else its meta position — as Measure mode reads it.
 */
function atomPositions(app: MolvisApp, ids: number[], count: number) {
  if (ids.length !== count) {
    throw new ParamError([`atoms: must hold exactly ${count} atom ids`]);
  }
  if (new Set(ids).size !== count) {
    throw new ParamError(["atoms: atom ids must be distinct"]);
  }
  const index = app.world.sceneIndex;
  const metas = ids.map((id) => index.metaRegistry.atoms.getMeta(id));
  const missing = ids.filter((_, i) => !metas[i]);
  if (missing.length > 0) {
    throw new ParamError([`atoms: no atom ${missing.join(", ")} in the scene`]);
  }
  const state = index.meshRegistry.getAtomState();
  return ids.map((id, i) => {
    const center = state?.read(id, "instanceData");
    const { x, y, z } = metas[i]?.position ?? { x: 0, y: 0, z: 0 };
    return center
      ? new Vector3(center[0], center[1], center[2])
      : new Vector3(x, y, z);
  });
}

/**
 * A command measuring `count` atoms. The frame's cell (an owned copy) is
 * held for one measurement, so periodic pairs use their minimum image.
 */
function measureCommand(
  name: string,
  title: string,
  description: string,
  count: number,
  unit: string,
  measure: (box: Box | undefined, points: Vector3[]) => number,
): CommandSpec {
  return {
    name,
    title,
    description,
    params: {
      atoms: atomIds(`${count} scene atom ids, in measurement order`),
    },
    run: (app, p) => {
      const points = atomPositions(app, p.atoms as number[], count);
      const box = app.system.frame.box;
      try {
        return { value: measure(box, points), unit };
      } finally {
        box?.free();
      }
    },
  };
}

/**
 * Distance, angle and dihedral between scene atoms — the values Measure mode
 * shows, minimum-imaged through the frame's cell when it has one.
 */
export const MEASURE_COMMANDS: readonly CommandSpec[] = [
  measureCommand(
    "measure.distance",
    "Measure distance",
    "Distance between two atoms, in Å",
    2,
    "Å",
    (box, [a, b]) => measureDisplacement(box, a, b).length(),
  ),
  measureCommand(
    "measure.angle",
    "Measure angle",
    "Angle i–j–k at the middle atom j, in degrees within [0, 180]",
    3,
    "deg",
    (box, [a, b, c]) => measureAngle(box, a, b, c) * RAD_TO_DEG,
  ),
  measureCommand(
    "measure.dihedral",
    "Measure dihedral",
    "Dihedral i–j–k–l about the j–k axis, in degrees within (-180, 180], signed as Measure mode shows it",
    4,
    "deg",
    (box, [a, b, c, d]) => {
      const radians = measureDihedral(box, a, b, c, d);
      if (radians === null) {
        throw new ParamError([
          "atoms: the middle two atoms coincide, so the dihedral axis is undefined",
        ]);
      }
      return radians * RAD_TO_DEG;
    },
  ),
];
