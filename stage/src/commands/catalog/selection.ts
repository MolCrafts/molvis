import type { MolvisApp } from "../../app";
import { ParamError } from "../../pipeline/param_schema";
import { encodeFrame } from "../../transport/rpc/serialization";
import { BinaryResult, type CommandSpec } from "../registry";
import { getSelectedCommand, SelectAtomByIdCommand } from "../selection";

const SELECT_OPS = ["replace", "add", "remove", "toggle"] as const;
type SelectOp = (typeof SELECT_OPS)[number];

/**
 * Write the canvas selection into the active region and report it. The reply
 * is what Python unblocks on, and saving pending edits can renumber atoms:
 * finish the region first, then read the live sets it uses.
 */
async function liveSelection(app: MolvisApp) {
  await app.writeLiveSelectionToActive({ preserveLiveSelection: true });
  const { atoms, bonds } = app.primary.selection.getState();
  return { success: true, atom_ids: [...atoms], bond_ids: [...bonds] };
}

export const SELECTION_COMMANDS: readonly CommandSpec[] = [
  {
    name: "selection.get",
    title: "Get selection",
    description:
      "The selected atoms and bonds as a standalone frame, columns on the buffer channel",
    params: {},
    run: (app) => {
      const { frame } = getSelectedCommand(app);
      try {
        const encoded = encodeFrame(frame, "selection.get");
        return new BinaryResult({ frame: encoded.frame }, encoded.buffers);
      } finally {
        frame.free();
      }
    },
  },
  {
    name: "selection.select_atoms",
    title: "Select atoms",
    description:
      "Replace the selection with these atoms and answer with the live selection",
    params: {
      ids: {
        kind: "list",
        label: "Atoms",
        description: "Atom ids (0-based rows of the atoms block)",
        default: [],
        item: {
          kind: "number",
          label: "Id",
          default: 0,
          integer: true,
          min: 0,
        },
      },
    },
    run: async (app, p) => {
      try {
        new SelectAtomByIdCommand(app, { ids: p.ids as number[] }).do();
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        throw new ParamError([`ids: ${error.message}`]);
      }
      return liveSelection(app);
    },
  },
  {
    name: "selection.clear",
    title: "Clear selection",
    description: "Deselect everything and empty the active selection step",
    palette: true,
    params: {},
    run: (app) => {
      app.primary.selection.clearSelection();
      void app.clearActiveSelectionContent();
      return { success: true };
    },
  },
  {
    name: "selection.select_by_expression",
    title: "Select by expression",
    description:
      "Combine the atoms a selection-language expression matches with the selection",
    params: {
      expression: {
        kind: "expression",
        label: "Expression",
        description: "Selection-language expression, such as `element == O`",
        default: "",
        required: true,
      },
      op: {
        kind: "enum",
        label: "Operation",
        description: "How the matches combine with the current selection",
        options: SELECT_OPS,
        default: "replace",
      },
    },
    run: async (app, p) => {
      const expression = p.expression as string;
      if (expression.trim() === "") {
        throw new ParamError(["expression: must not be empty"]);
      }
      try {
        app.primary.selection.selectByExpression(expression, p.op as SelectOp);
      } catch (error) {
        // Does not parse, or names a column this scene lacks.
        throw new ParamError([`expression: ${(error as Error).message}`]);
      }
      return liveSelection(app);
    },
  },
];
