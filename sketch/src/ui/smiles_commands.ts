import type { SketchBoard } from "../board/sketch_board";

export type SmilesDialog =
  | { insert: (text: string) => void }
  | { error: unknown; text?: string };

/** Actions for the editor's More menu. Clipboard access can be denied in webviews. */
export function smilesCommands(
  board: SketchBoard,
  show: (options: SmilesDialog) => void,
  clipboard: Pick<Clipboard, "writeText"> | undefined,
) {
  return {
    "Insert SMILES…": () =>
      show({
        insert(text) {
          board.insertSmiles(text);
          board.fitToView();
        },
      }),
    "Copy SMILES": async () => {
      let text: string | undefined;
      try {
        text = board.toSmiles();
        if (!text) return;
        if (!clipboard) throw new Error("Clipboard access is unavailable.");
        await clipboard.writeText(text);
      } catch (error) {
        show({ error, text });
      }
    },
  };
}
