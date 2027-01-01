import type { Mesh, Scene } from "@babylonjs/core";
import { toDomainUint, toRowIndex } from "@molcrafts/molvis-core";
import * as keys from "@molcrafts/molvis-core/keys";
import type { Frame } from "@molcrafts/molvis-core/molrs";
import { Frame as MolrsFrame } from "@molcrafts/molvis-core/molrs";
import type { MolvisApp } from "../app";
import type { SceneIndex } from "../scene_index";
import { materializeFrameFromScene } from "../scene_sync";
import type { SelectionState } from "../selection_manager";
import { gatherRows } from "../system/block_rows";
import { Command } from "./base";

function _getThinInstanceMatrixBuffer(mesh: Mesh): Float32Array | null {
  const storage = (
    mesh as unknown as {
      _thinInstanceDataStorage?: { matrixData?: Float32Array };
    }
  )._thinInstanceDataStorage;
  const buffer = storage?.matrixData ?? null;
  return buffer instanceof Float32Array ? buffer : null;
}

function _findThinInstanceMesh(
  scene: Scene,
  sceneIndex: SceneIndex,
  type: "atom" | "bond",
): Mesh | null {
  return (
    (scene.meshes.find((mesh) => {
      const asMesh = mesh as Mesh;
      if (!asMesh.hasThinInstances) return false;
      const meta = sceneIndex.getMeta(mesh.uniqueId, 0);
      return meta?.type === type;
    }) as Mesh | null) ?? null
  );
}

/**
 * Build a Frame holding just the selected atoms and bonds.
 *
 * Canvas selection is WYSIWYG against SceneIndex. When the working tree is
 * dirty, or any selected id is not a dense HEAD row, materialize from the
 * scene (canvas coordinates) and remap logical ids → dense rows. Clean HEAD
 * with in-range ids may use `system.frame` so extra columns are preserved.
 *
 * Bond endpoints are renumbered into the emitted atom subset so the returned
 * Frame stands on its own.
 */
export function getSelectedCommand(app: MolvisApp): { frame: Frame } {
  const selected = new MolrsFrame();
  const sm = app.primary.selection;
  const selectedAtomIds = [...sm.getSelectedAtomIds()].sort((a, b) => a - b);
  const selectedBondIds = [...sm.getSelectedBondIds()].sort((a, b) => a - b);
  if (selectedAtomIds.length === 0 && selectedBondIds.length === 0) {
    return { frame: selected };
  }

  const head = app.frame;
  const headAtoms = head?.has("atoms") ? head.get("atoms") : undefined;
  const headN = headAtoms?.nRows ?? 0;
  const headBonds = head?.has("bonds") ? head.get("bonds") : undefined;
  const headBondN = headBonds?.nRows ?? 0;
  const dirty = app.world.sceneIndex.hasUnsavedChanges;
  const idsOutOfHead =
    selectedAtomIds.some((id) => id < 0 || id >= headN) ||
    selectedBondIds.some((id) => id < 0 || id >= headBondN);

  // Prefer scene whenever canvas may disagree with HEAD (dirty or edit-only ids).
  const useScene = dirty || !head || headN === 0 || idsOutOfHead;

  let source = head;
  let ownsSource = false;
  let atomRows = selectedAtomIds;
  let bondRows = selectedBondIds;

  if (useScene) {
    const built = materializeFrameFromScene(app.world.sceneIndex, {
      sourceFrame: head ?? undefined,
      markSaved: false,
    });
    source = built.frame;
    ownsSource = true;
    atomRows = selectedAtomIds
      .map((id) => built.atomIdToFrameIndex.get(id))
      .filter((row): row is number => row !== undefined);
    bondRows = selectedBondIds
      .map((id) => built.bondIdToFrameIndex.get(id))
      .filter((row): row is number => row !== undefined);
    // Selected ids with no scene meta: fail loudly rather than export HEAD ghosts.
    if (
      atomRows.length !== selectedAtomIds.length ||
      bondRows.length !== selectedBondIds.length
    ) {
      const missingAtoms = selectedAtomIds.filter(
        (id) => !built.atomIdToFrameIndex.has(id),
      );
      const missingBonds = selectedBondIds.filter(
        (id) => !built.bondIdToFrameIndex.has(id),
      );
      if (ownsSource) source.free?.();
      throw new Error(
        `get_selected: selection refers to entities not on the canvas` +
          (missingAtoms.length ? ` (atoms: ${missingAtoms.join(",")})` : "") +
          (missingBonds.length ? ` (bonds: ${missingBonds.join(",")})` : ""),
      );
    }
  }

  try {
    const sourceAtoms = source?.has("atoms") ? source.get("atoms") : undefined;
    if (sourceAtoms && atomRows.length > 0) {
      const n = sourceAtoms.nRows;
      const validRows = atomRows.filter((i) => i >= 0 && i < n);
      if (validRows.length > 0) {
        gatherRows(sourceAtoms, selected.createBlock("atoms"), validRows);
      }
    }

    const sourceBonds = source?.has("bonds") ? source.get("bonds") : undefined;
    if (sourceBonds && bondRows.length > 0) {
      const keptAtomRows =
        atomRows.length > 0
          ? atomRows.filter((i) => {
              const sa = source?.has("atoms") ? source.get("atoms") : undefined;
              return sa != null && i >= 0 && i < sa.nRows;
            })
          : atomRows;
      // Endpoints index the full source, so a bond is only meaningful when
      // both atoms came along.
      const remap = new Map(keptAtomRows.map((row, i) => [row, i]));
      const sourceI = sourceBonds.view(keys.ATOMI) as BigUint64Array;
      const sourceJ = sourceBonds.view(keys.ATOMJ) as BigUint64Array;
      const keptRows =
        sourceI && sourceJ
          ? bondRows.filter((row) => {
              if (row < 0 || row >= sourceBonds.nRows) return false;
              return (
                remap.has(toRowIndex(sourceI[row])) &&
                remap.has(toRowIndex(sourceJ[row]))
              );
            })
          : bondRows;

      if (keptRows.length > 0) {
        const bonds = selected.createBlock("bonds");
        gatherRows(sourceBonds, bonds, keptRows);
        if (sourceI && sourceJ) {
          bonds.set(
            keys.ATOMI,
            toDomainUint(
              keptRows.map((row) => remap.get(toRowIndex(sourceI[row])) ?? 0),
            ),
          );
          bonds.set(
            keys.ATOMJ,
            toDomainUint(
              keptRows.map((row) => remap.get(toRowIndex(sourceJ[row])) ?? 0),
            ),
          );
        }
      }
    }
  } finally {
    if (ownsSource && source) {
      source.free?.();
    }
  }

  return { frame: selected };
}

/**
 * Command to select atoms by their IDs.
 */
export class SelectAtomByIdCommand extends Command<void> {
  private readonly atomIds: Set<number>;
  private prevSelection?: SelectionState;
  private wasExpression = false;

  constructor(app: MolvisApp, args: { ids: number[] | number }) {
    super(app);
    this.atomIds = new Set(Array.isArray(args.ids) ? args.ids : [args.ids]);
  }

  static validate(sceneIndex: SceneIndex, ids: Iterable<number>): void {
    for (const id of ids) {
      if (!Number.isInteger(id) || id < 0) {
        throw new RangeError(
          `select_atoms: expected a non-negative integer atom ID, got ${id}`,
        );
      }
      if (!sceneIndex.metaRegistry.atoms.getMeta(id)) {
        throw new RangeError(`select_atoms: atom ${id} is not on the canvas`);
      }
    }
  }

  do(): void {
    const { sceneIndex } = this.app.world;
    const sm = this.app.primary.selection;
    SelectAtomByIdCommand.validate(sceneIndex, this.atomIds);
    this.prevSelection = sm.getState();
    this.wasExpression = sm.hasExpressionSelectionContext();
    sm.setHighlightColor(null);
    sm.replaceAtomsByIds(this.atomIds);
  }

  undo(): Command {
    if (!this.prevSelection) return this;
    const sm = this.app.primary.selection;
    const { atoms, bonds, highlightColor } = this.prevSelection;
    sm.setHighlightColor(highlightColor ?? null);
    sm.apply(
      { type: "replace", atoms, bonds },
      { source: this.wasExpression ? "expression" : "manual" },
    );
    return this;
  }
}
