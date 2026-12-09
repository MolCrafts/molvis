import { ParamError } from "../../pipeline/param_schema";
import { encodeFrame } from "../../transport/rpc/serialization";
import { BinaryResult, type CommandSpec } from "../registry";
import { getSelectedCommand, SelectAtomByIdCommand } from "../selection";

const SELECT_OPS = ["replace", "add", "remove", "toggle"] as const;
type SelectOp = (typeof SELECT_OPS)[number];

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
      new SelectAtomByIdCommand(app, { ids: p.ids as number[] }).do();
      // The reply is what Python unblocks on. Finish the manual region first,
      // then report the live set so `stage.selection` is not still empty.
      await app.writeLiveSelectionToActive();
      const meta = app.primary.selection.getSelectedMeta();
      return {
        success: true,
        atom_ids: meta.atoms.atomId,
        bond_ids: meta.bonds.bondId,
      };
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
    run: (app, p) => {
      const expression = p.expression as string;
      if (expression.trim() === "") {
        throw new ParamError(["expression: must not be empty"]);
      }
      app.primary.selection.selectByExpression(expression, p.op as SelectOp);
      void app.writeLiveSelectionToActive();
      return { success: true };
    },
  },
];
