import type { MolvisApp } from "../../app";
import { ParamError, type ParamSpec } from "../../pipeline/param_schema";
import type { Command } from "../base";
import { CompositeCommand } from "../composite";
import {
  DeleteAtomCommand,
  DeleteBondCommand,
  SetAtomElementCommand,
  SetBondOrderCommand,
} from "../draw";
import type { CommandSpec } from "../registry";

function sceneIds(label: string, description: string): ParamSpec {
  return {
    kind: "list",
    label,
    description,
    default: [],
    required: true,
    item: { kind: "number", label: "Id", default: 0, integer: true, min: 0 },
  };
}

/**
 * The distinct ids, in first-seen order, after checking each names an
 * entity in the scene; at least one is needed.
 */
function existingIds(
  ids: number[],
  exists: (id: number) => boolean,
  noun: "atom" | "bond",
): number[] {
  if (ids.length === 0) throw new ParamError(["ids: must name at least one"]);
  const unique = [...new Set(ids)];
  const missing = unique.filter((id) => !exists(id));
  if (missing.length > 0) {
    throw new ParamError([
      `ids: no ${noun} ${missing.join(", ")} in the scene`,
    ]);
  }
  return unique;
}

function atomIds(app: MolvisApp, ids: unknown): number[] {
  const atoms = app.world.sceneIndex.metaRegistry.atoms;
  return existingIds(ids as number[], (id) => !!atoms.getMeta(id), "atom");
}

function bondIds(app: MolvisApp, ids: unknown): number[] {
  const bonds = app.world.sceneIndex.metaRegistry.bonds;
  return existingIds(ids as number[], (id) => !!bonds.getMeta(id), "bond");
}

/** Run `steps` as one undo step and redraw. */
async function executeAll(
  app: MolvisApp,
  steps: Command<unknown>[],
): Promise<void> {
  await app.commandManager.execute(new CompositeCommand(app, steps));
  app.world.renderOnce();
}

/**
 * Atom and bond edits by id — what Edit mode does by clicking. Each call is
 * one undo step however many ids it names.
 */
export const EDIT_COMMANDS: readonly CommandSpec[] = [
  {
    name: "edit.delete_atoms",
    title: "Delete atoms",
    description: "Delete atoms and every bond attached to them",
    params: { ids: sceneIds("Atoms", "Scene atom ids") },
    run: async (app, p) => {
      const ids = atomIds(app, p.ids);
      const topology = app.world.sceneIndex.topology;
      const bonds = new Set(ids.flatMap((id) => [...topology.incident(id)]));
      await executeAll(
        app,
        ids.map((id) => new DeleteAtomCommand(app, id)),
      );
      return { success: true, atoms: ids.length, bonds: bonds.size };
    },
  },
  {
    name: "edit.delete_bonds",
    title: "Delete bonds",
    description: "Delete bonds, keeping their atoms",
    params: { ids: sceneIds("Bonds", "Scene bond ids") },
    run: async (app, p) => {
      const ids = bondIds(app, p.ids);
      await executeAll(
        app,
        ids.map((id) => new DeleteBondCommand(app, id)),
      );
      return { success: true, bonds: ids.length };
    },
  },
  {
    name: "edit.set_element",
    title: "Set element",
    description: "Change atoms' element, keeping their ids and bonds",
    params: {
      ids: sceneIds("Atoms", "Scene atom ids"),
      element: {
        kind: "element",
        label: "Element",
        description: "Element symbol",
        default: null,
        required: true,
      },
    },
    run: async (app, p) => {
      const ids = atomIds(app, p.ids);
      const element = p.element as string;
      await executeAll(
        app,
        ids.map((id) => new SetAtomElementCommand(app, id, element)),
      );
      return { success: true, atoms: ids.length, element };
    },
  },
  {
    name: "edit.set_bond_order",
    title: "Set bond order",
    description: "Make bonds single, double or triple",
    params: {
      ids: sceneIds("Bonds", "Scene bond ids"),
      order: {
        kind: "number",
        label: "Order",
        description: "Lewis bond order: 1, 2 or 3",
        default: 1,
        integer: true,
        min: 1,
        max: 3,
        required: true,
      },
    },
    run: async (app, p) => {
      const ids = bondIds(app, p.ids);
      const order = p.order as number;
      await executeAll(
        app,
        ids.map((id) => new SetBondOrderCommand(app, id, order)),
      );
      return { success: true, bonds: ids.length, order };
    },
  },
];
