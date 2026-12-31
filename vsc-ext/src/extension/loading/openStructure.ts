import {
  DUMP_LOCAL_SUFFIX,
  FILE_FORMAT_REGISTRY,
  MREC_DIR_SUFFIX,
  MREC_ZIP_SUFFIX,
  STL_SUFFIX,
} from "@molcrafts/molvis-stage/io/formats";
import * as vscode from "vscode";
import { FORMAT_MENU, formatMenuLabel } from "./formatMenu";
import { showStructureDialog } from "./structureDialog";

/**
 * Open-dialog filters: `Software kind - .ext` names.
 * Filter values still include every registry alias so `.ent` / `.extxyz`
 * stay visible under the matching row.
 */
export function molecularOpenDialogFilters(): {
  [name: string]: string[];
} {
  const allExts = new Set<string>();
  const filters: { [name: string]: string[] } = {};

  for (const entry of FORMAT_MENU) {
    const registry = FILE_FORMAT_REGISTRY.find(
      (d) => d.format === entry.format,
    );
    const exts = registry
      ? [...registry.extensions]
      : entry.suffixes.map((s) => (s.startsWith(".") ? s.slice(1) : s));
    filters[formatMenuLabel(entry)] = exts;
    for (const ext of exts) allExts.add(ext);
  }

  // Native filters match only the last extension of compound suffixes.
  for (const [label, suffix] of [
    ["mrec directory", MREC_DIR_SUFFIX],
    ["mrec archive", MREC_ZIP_SUFFIX],
    ["STL mesh", STL_SUFFIX],
    ["LAMMPS dump local", DUMP_LOCAL_SUFFIX],
  ]) {
    const ext = suffix.slice(suffix.lastIndexOf(".") + 1);
    allExts.add(ext);
    filters[`${label} - ${suffix}`] = [ext];
  }
  return { All: [...allExts], ...filters, "All files": ["*"] };
}

/**
 * Prompt the user to pick a structure / trajectory file (or mrec folder).
 * Returns `undefined` if the dialog is cancelled.
 */
export async function pickMolecularUri(): Promise<vscode.Uri | undefined> {
  return showStructureDialog(
    process.platform,
    vscode.window,
    vscode.workspace.fs,
    molecularOpenDialogFilters(),
  );
}
