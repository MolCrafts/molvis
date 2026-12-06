import type { CommandSpec } from "../registry";

/** Undo and redo of the app's edit history, by name and by key. */
export const HISTORY_COMMANDS: readonly CommandSpec[] = [
  {
    name: "history.undo",
    title: "Undo",
    description: "Reverse the last edit",
    params: {},
    shortcut: "Mod+Z",
    palette: true,
    available: (app) => app.commandManager.canUndo(),
    run: async (app) => ({ undone: await app.commandManager.undo() }),
  },
  {
    name: "history.redo",
    title: "Redo",
    description: "Apply the last undone edit again",
    params: {},
    shortcut: "Mod+Shift+Z",
    palette: true,
    available: (app) => app.commandManager.canRedo(),
    run: async (app) => ({ redone: await app.commandManager.redo() }),
  },
];
