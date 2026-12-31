import { expect, it } from "@rstest/core";
import { SketchBoard } from "../../src/board/sketch_board";
import {
  type SmilesDialog,
  smilesCommands,
} from "../../src/ui/smiles_commands";

it("inserts and copies through the Sketch menu, with a retry on invalid input", async () => {
  const board = new SketchBoard();
  let copied = "";
  const menu = smilesCommands(
    board,
    (dialog) => {
      if (!("insert" in dialog)) throw dialog.error;
      expect(() => dialog.insert("C(")).toThrow();
      expect(board.getState().canUndo).toBe(false);
      dialog.insert("CCO");
    },
    {
      async writeText(text) {
        copied = text;
      },
    },
  );
  menu["Insert SMILES…"]();
  expect(board.getState()).toMatchObject({ atomCount: 3, bondCount: 2 });
  await menu["Copy SMILES"]();
  const copy = new SketchBoard();
  copy.insertSmiles(copied);
  expect(copy.getState()).toMatchObject({ atomCount: 3, bondCount: 2 });
});

it("offers the text for manual copying when clipboard access is denied", async () => {
  const board = new SketchBoard();
  const dialogs: SmilesDialog[] = [];
  const denied = new Error("permission denied");
  const menu = smilesCommands(board, (options) => dialogs.push(options), {
    async writeText() {
      throw denied;
    },
  });
  await menu["Copy SMILES"]();
  expect(dialogs).toHaveLength(0);
  board.insertSmiles("[NH4+]");
  await menu["Copy SMILES"]();
  expect(dialogs).toEqual([{ error: denied, text: "[NH4+]" }]);
});
