/**
 * Commands: undoable `Command<T>` classes for user edits, and the app's
 * by-name {@link commands} registry (`./catalog`) that RPC, the palette and
 * `app.execute` dispatch through.
 */

export { Command } from "./base";
export { commands } from "./catalog";
export {
  BinaryResult,
  type CommandDescription,
  CommandRegistry,
  type CommandSpec,
} from "./registry";
export {
  commandForKey,
  formatShortcut,
  type KeyChord,
  matchesShortcut,
  type PaletteCommand,
  paletteCommands,
} from "./shortcut";

import { SetAtomLabelsCommand } from "./atom_labels";
import { SetAttributeCommand } from "./attributes";
import { CameraAnimateCommand } from "./camera";
import { ClearSceneCommand } from "./clear";
import {
  DeleteAtomCommand,
  DeleteBondCommand,
  DrawAtomCommand,
  DrawBondCommand,
} from "./draw";
import { ExportFrameCommand, NewFrameCommand } from "./frame";
import { MarkAtomCommand, UnmarkAtomCommand } from "./mark_atom";
import {
  AddOverlayCommand,
  RemoveOverlayCommand,
  UpdateOverlayCommand,
} from "./overlays";
import { SetVisualStyleCommand } from "./representation";
import { getSelectedCommand, SelectAtomByIdCommand } from "./selection";
import { TakeSnapshotCommand } from "./snapshot";

export type { GetSelectedResponse } from "../selection_manager";
export type { CameraAnimateArgs } from "./camera";
// Public types
// Re-export for downstream consumers.
export {
  AddOverlayCommand,
  CameraAnimateCommand,
  ClearSceneCommand,
  DeleteAtomCommand,
  DeleteBondCommand,
  DrawAtomCommand,
  DrawBondCommand,
  ExportFrameCommand,
  getSelectedCommand,
  MarkAtomCommand,
  NewFrameCommand,
  RemoveOverlayCommand,
  SelectAtomByIdCommand,
  SetAtomLabelsCommand,
  SetAttributeCommand,
  SetVisualStyleCommand,
  TakeSnapshotCommand,
  UnmarkAtomCommand,
  UpdateOverlayCommand,
};
